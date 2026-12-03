// The update collector for one unit instance (PLAN.md sections 8.1 and 8.2).
//
// It reads pages of updates forward from the last offset it stored, as Sandtable's reader user,
// which may read as any party. It stores headers only, each with its root actions (shared/roots.ts):
// the choice and acting parties that started it. When it reaches the node's ledger end it
// records the record time the node has reached on each synchronizer, then polls.
//
// `step` does one unit of work and returns how long to wait before the next, so tests drive it
// without timers. The supervisor runs one loop per unit around it.

import { NodeError, type Actor, type LedgerApi, type LedgerUpdate, type NodeAccess, type UnitSnapshot, type UpdateFilter, READER_USER } from "@sandtable/model";
import { rootActions, type LedgerHeader } from "../shared/roots.ts";
import type { UnitIndex } from "./store.ts";

// The user with the right to read as any party, which the unit kinds create on every participant.
export const READER: Actor = { userId: READER_USER };

export const ANY_PARTY: UpdateFilter = { kind: "any-party" };

// Canton's error code for a read below the pruning offset.
export const PRUNED_CODE = "PARTICIPANT_PRUNED_DATA_ACCESSED";

// The Ledger API as the reader user. `latestPrunedOffset` is inclusive, 0 when nothing is pruned.
export type PrunableLedgerApi = LedgerApi;

export function readerLedger(nodes: NodeAccess, unit: string): PrunableLedgerApi {
  return nodes.ledger(unit, READER);
}

export interface CollectorOptions {
  pageSize: number;
  // Wait between polls once caught up.
  pollMs: number;
  // Wait between checks while the unit is not running.
  idleMs: number;
  // Wait after a failure: doubles from the minimum up to the maximum.
  backoffMinMs: number;
  backoffMaxMs: number;
  // A node whose record time on a synchronizer is this far behind the newest any other unit has
  // reached there is lagging. An idle participant can trail by up to a minute (spike, F19).
  lagThresholdMs: number;
  // How often the list of connected synchronizers is read again.
  synchronizerRefreshMs: number;
}

export const DEFAULT_COLLECTOR_OPTIONS: CollectorOptions = {
  pageSize: 200,
  pollMs: 1000,
  idleMs: 2000,
  backoffMinMs: 500,
  backoffMaxMs: 15_000,
  lagThresholdMs: 90_000,
  synchronizerRefreshMs: 30_000,
};

// Whether the collector should read, from what the network reports about the unit.
export type UnitPresence =
  | { kind: "active" }
  // Not created or not joined yet: nothing to read.
  | { kind: "idle"; reason: string }
  // Stopped on purpose.
  | { kind: "paused"; reason: string }
  // Expected to run but known to be away, such as while the shared processes restart.
  | { kind: "away"; reason: string };

export function presenceOf(unit: UnitSnapshot): UnitPresence {
  if (unit.activity === "restarting") return { kind: "away", reason: "The shared processes are restarting." };
  // "unknown": Docker cannot be reached, but the node may still answer, so ask it.
  switch (unit.status) {
    case "running":
    case "degraded":
    case "orphaned":
    case "stray":
    case "failed":
    case "unknown":
      return { kind: "active" };
    case "stopped":
      // An offline validator's node keeps running and answers reads; it only sees no new transactions.
      if (unit.intent === "offline") return { kind: "active" };
      return { kind: "paused", reason: unit.kind === "validator" ? "The validator is parked." : "The unit is stopped." };
    case "absent":
    case "creating":
    case "joining":
      return { kind: "idle", reason: `The unit is ${unit.status}.` };
    case "interrupted":
      return { kind: "away", reason: "The unit is interrupted: its intent is running, but it is not." };
    case "removing":
    case "departed":
      return { kind: "away", reason: `The unit is ${unit.status}.` };
  }
}

export interface CollectorHooks {
  now(): number;
  // The newest record time, in milliseconds, that any other unit's node has reached on a synchronizer.
  frontier(synchronizerId: string, self: UnitIndex): number | null;
  // Called after the status or the stored headers change.
  changed(index: UnitIndex): void;
  // Called with the headers a collector that was already live stored: updates as they happen, not
  // history read while catching up. Before `changed` for the same page.
  stored?(index: UnitIndex, headers: LedgerHeader[]): void;
}

const READING_STATES = new Set(["catching-up", "live", "lagging", "pruned-gap"]);

export class UnitCollector {
  readonly index: UnitIndex;
  private readonly nodes: NodeAccess;
  private readonly options: CollectorOptions;
  private readonly hooks: CollectorHooks;
  private presence: UnitPresence = { kind: "idle", reason: "The unit has not been observed yet." };
  private api: PrunableLedgerApi | null = null;
  private connected: string[] = [];
  private connectedReadAt: number | null = null;
  private failures = 0;
  private afterGap = false;
  private stopped = false;

  constructor(index: UnitIndex, nodes: NodeAccess, options: CollectorOptions, hooks: CollectorHooks) {
    this.index = index;
    this.nodes = nodes;
    this.options = options;
    this.hooks = hooks;
  }

  setPresence(presence: UnitPresence): void {
    this.presence = presence;
  }

  // Leaves the status at `state` for good. A step still running when this is called cannot change
  // it afterwards.
  stop(state: UnitIndex["state"], detail: string): void {
    this.report(state, null, detail);
    this.stopped = true;
  }

  private report(state: UnitIndex["state"], error: string | null, detail: string | null = null): void {
    if (this.stopped) return;
    const ix = this.index;
    if (ix.state === state && ix.error === error && ix.detail === detail) return;
    ix.state = state;
    ix.error = error;
    ix.detail = detail;
    ix.updatedAt = new Date(this.hooks.now()).toISOString();
    this.hooks.changed(ix);
  }

  async step(): Promise<number> {
    const presence = this.presence;
    if (presence.kind !== "active") {
      this.api = null;
      if (presence.kind === "paused") this.report("paused", null, presence.reason);
      else if (presence.kind === "idle") this.report("idle", null, presence.reason);
      else this.report("offline", presence.reason, presence.reason);
      return this.options.idleMs;
    }
    const connecting = !READING_STATES.has(this.index.state);
    if (connecting) this.report("connecting", this.index.error, null);
    try {
      this.api ??= readerLedger(this.nodes, this.index.unit);
      const api = this.api;
      // On every (re)connection, skip what the node pruned while nobody read (PLAN.md section 8.2,
      // steps 1 and 2). Pruning while reading shows up as an error on the next page instead.
      if (connecting) await this.skipPruned(api);
      await this.refreshSynchronizers(api);
      const full = await this.readPage(api);
      if (full) {
        this.failures = 0;
        this.report(this.afterGap ? "pruned-gap" : "catching-up", null, this.afterGap ? this.gapDetail() : null);
        return 0;
      }
      const end = await api.ledgerEnd(this.synchronizerIds());
      this.failures = 0;
      this.index.ledgerEndOffset = end.offset;
      this.index.recordTimes = { ...this.index.recordTimes, ...end.recordTimes };
      this.afterGap = false;
      const lag = this.lag();
      if (lag) this.report("lagging", null, lag);
      else this.report("live", null, null);
      return this.options.pollMs;
    } catch (error) {
      this.failures += 1;
      // Ask node access again on the next attempt: the unit's endpoints may have changed.
      this.api = null;
      this.connectedReadAt = null;
      this.report(stateFor(error), describe(error), null);
      return Math.min(this.options.backoffMaxMs, this.options.backoffMinMs * 2 ** (this.failures - 1));
    }
  }

  // Reads one page forward from the last offset read. Returns true when the page was full, so
  // there is more to read right away.
  private async readPage(api: PrunableLedgerApi): Promise<boolean> {
    const pageSize = this.options.pageSize;
    let after = this.index.readUpTo ?? 0;
    let page: { updates: LedgerUpdate[]; highestOffset: number };
    try {
      page = await api.updatesPage({ afterOffset: after, maxPageSize: pageSize, filter: ANY_PARTY });
    } catch (error) {
      if (!isPrunedError(error)) throw error;
      // The node pruned history the collector had not read since it connected.
      await this.skipPruned(api);
      const resumed = this.index.readUpTo ?? 0;
      if (resumed <= after) throw error;
      after = resumed;
      page = await api.updatesPage({ afterOffset: after, maxPageSize: pageSize, filter: ANY_PARTY });
    }
    this.index.begin(after);
    const headers = page.updates.map((update) => headerOf(this.index.unit, update));
    const wasLive = this.index.state === "live" || this.index.state === "lagging";
    const coveredAfter = this.index.coveredAfter;
    const seen = new Set<number>();
    const fresh = wasLive
      ? headers.filter((header) => {
          const isNew = !seen.has(header.offset) && !this.index.has(header.offset) && (coveredAfter === null || header.offset > coveredAfter);
          seen.add(header.offset);
          return isNew;
        })
      : [];
    const added = this.index.store(headers);
    if (fresh.length > 0) this.hooks.stored?.(this.index, fresh);
    const full = page.updates.length >= pageSize;
    const last = maxOffset(page.updates);
    // A full page may end before the page's upper bound, so continue from its last update. Reading
    // an update twice is harmless; skipping one is not.
    const reached = full && last !== null ? last : Math.max(last ?? after, page.highestOffset);
    const before = this.index.readUpTo;
    this.index.advance(reached);
    if (added > 0 || this.index.readUpTo !== before) {
      this.index.updatedAt = new Date(this.hooks.now()).toISOString();
      this.hooks.changed(this.index);
    }
    return full;
  }

  // When the node has pruned past what the collector read, coverage restarts after the pruning
  // offset and the gap is reported. Nothing is pruned when the offset is 0.
  private async skipPruned(api: PrunableLedgerApi): Promise<void> {
    const pruned = await api.latestPrunedOffset();
    const read = this.index.readUpTo ?? 0;
    if (pruned <= read) return;
    this.index.restartAfterGap(read + 1, pruned);
    this.afterGap = true;
    this.report("pruned-gap", null, this.gapDetail());
  }

  private async refreshSynchronizers(api: LedgerApi): Promise<void> {
    const now = this.hooks.now();
    if (this.connectedReadAt !== null && now - this.connectedReadAt < this.options.synchronizerRefreshMs) return;
    this.connected = (await api.connectedSynchronizers()).map((s) => s.synchronizerId);
    this.connectedReadAt = now;
  }

  private synchronizerIds(): string[] {
    return [...new Set([...this.connected, ...this.index.synchronizerIds, ...Object.keys(this.index.recordTimes)])].sort();
  }

  // Why the node is lagging, or null when it is not.
  private lag(): string | null {
    const behind: string[] = [];
    for (const [synchronizerId, time] of Object.entries(this.index.recordTimes)) {
      const mine = Date.parse(time);
      const frontier = this.hooks.frontier(synchronizerId, this.index);
      if (Number.isNaN(mine) || frontier === null) continue;
      const lagMs = frontier - mine;
      if (lagMs > this.options.lagThresholdMs) behind.push(`${Math.round(lagMs / 1000)} s behind on ${synchronizerId}`);
    }
    return behind.length > 0 ? `The node's record time is ${behind.join(", ")}, compared with the newest another unit has reached.` : null;
  }

  private gapDetail(): string | null {
    const gap = this.index.prunedGap;
    return gap ? `The node pruned offsets ${gap.fromOffset} to ${gap.toOffset} before Sandtable read them.` : null;
  }
}

export function isPrunedError(error: unknown): boolean {
  return error instanceof NodeError && (error.code === PRUNED_CODE || error.message.includes(PRUNED_CODE));
}

export function stateFor(error: unknown): UnitIndex["state"] {
  if (error instanceof NodeError) {
    if (error.reason === "unreachable") return "offline";
    if (error.reason === "unauthorized") return "unauthorized";
  }
  return "error";
}

export function describe(error: unknown): string {
  if (error instanceof NodeError) return error.code ? `${error.code}: ${error.message}` : error.message;
  return error instanceof Error ? error.message : String(error);
}

// The header kept for an update. Templates and witnesses are the union of what the header says and
// what the events carry, so a header without them still filters by party.
export function headerOf(unit: string, update: LedgerUpdate): LedgerHeader {
  const templates = new Set(update.header.templates);
  const witnesses = new Set(update.header.witnesses);
  for (const event of update.events) {
    templates.add(event.templateId);
    for (const party of event.witnesses) witnesses.add(party);
  }
  return { ...update.header, unit, templates: [...templates], witnesses: [...witnesses], roots: rootActions(update.events) };
}

function maxOffset(updates: readonly LedgerUpdate[]): number | null {
  let max: number | null = null;
  for (const update of updates) if (max === null || update.header.offset > max) max = update.header.offset;
  return max;
}
