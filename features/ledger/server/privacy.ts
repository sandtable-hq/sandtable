// The privacy view's evidence (PLAN.md section 8.3). For one update id, every participant unit's
// node is asked, as the reader user, concurrently and with a time limit per node, and one cell per
// unit is decided with decideCell. The evidence comes from the nodes at the time of asking:
//
// 1. Look the update id up with the participant-wide filter. A node that returns it "sees" it. One
//    that did not see it answers UPDATE_NOT_FOUND.
// 2. For a node that answered UPDATE_NOT_FOUND, convert the transaction's record time on its
//    synchronizer to an offset there. "Not observed yet" means the node has not reached that time.
// 3. Find the record time of that node's first update on the synchronizer. Converting a time from
//    before the participant joined returns offset 1 rather than failing (spike, F19), so the first
//    update decides "not linked then".
//
// The index is used for two things only, never for a cell's answer: the transaction's record time
// when no node that was asked returns the update, and a participant's first update when the index
// holds that participant's history from its very first offset. A participant's first update never
// changes, so once known it is remembered.
//
// Each question carries a signal (LedgerCallOptions) that aborts when its time limit passes or the
// client that asked goes away, so a node that does not answer has its request cancelled rather than
// left running.

import {
  handler,
  NodeError,
  type LedgerApi,
  type LedgerCallOptions,
  type LedgerUpdate,
  type NetworkSnapshot,
  type RegisteredRoute,
  type ServerContext,
  type UnitSnapshot,
  type UpdateHeader,
} from "@sandtable/model";
import {
  decideCell,
  ledgerRoutes,
  privacyEvents,
  type CellEvidence,
  type PrivacyCellReport,
  type PrivacyRow,
  type PrivacyTransaction,
} from "../shared/index.ts";
import { ANY_PARTY, describe, headerOf, presenceOf, READER, type UnitPresence } from "./collector.ts";
import { RouteError } from "./errors.ts";
import type { LedgerIndex } from "./store.ts";
import { isParticipantUnit } from "./supervisor.ts";

export interface PrivacyOptions {
  // How long one node gets to answer one question. A node that takes longer is unknown.
  nodeTimeoutMs: number;
  // Reading a participant's first update from its node: the page size, and how many pages at most.
  firstUpdatePageSize: number;
  firstUpdateMaxPages: number;
  // How many first updates are remembered, one per participant and synchronizer.
  rememberedFirstUpdates: number;
  now(): number;
}

export const DEFAULT_PRIVACY_OPTIONS: PrivacyOptions = {
  nodeTimeoutMs: 5000,
  firstUpdatePageSize: 200,
  firstUpdateMaxPages: 5,
  rememberedFirstUpdates: 2000,
  now: () => Date.now(),
};

// The update id is not known on any node: UPDATE_NOT_FOUND, which canton-client returns as null.
const UPDATE_NOT_FOUND = "UPDATE_NOT_FOUND";

type Lookup =
  | { kind: "found"; update: LedgerUpdate }
  | { kind: "not-found" }
  | { kind: "failed"; reason: string }
  // Not asked, because the unit is not running.
  | { kind: "not-asked"; reason: string };

type FirstUpdate =
  { kind: "known"; recordTime: string; offset: number; source: "index" | "node" | "remembered" } | { kind: "none" } | { kind: "unknown"; reason: string };

type Conversion = NonNullable<CellEvidence["conversion"]>;

// A node that did not answer within the time limit.
class NodeTimeout extends Error {
  readonly ms: number;
  constructor(ms: number) {
    super(`The node did not answer within ${formatSeconds(ms)}.`);
    this.name = "NodeTimeout";
    this.ms = ms;
  }
}

export class PrivacyGatherer {
  private readonly index: LedgerIndex;
  private readonly options: PrivacyOptions;
  // First updates by participant and synchronizer. They never change, so they are kept until the
  // limit pushes the oldest out.
  private readonly remembered = new Map<string, { recordTime: string; offset: number }>();
  private readonly reading = new Map<string, Promise<FirstUpdate>>();

  constructor(index: LedgerIndex, options: Partial<PrivacyOptions> = {}) {
    this.index = index;
    this.options = { ...DEFAULT_PRIVACY_OPTIONS, ...options };
  }

  // One row of the matrix. `fallback` is the network as the collectors last saw it, used when the
  // network cannot be read now. Then every unit is asked, since a stopped one simply fails. `signal`
  // aborts every question still waiting, such as when the client that asked goes away.
  async row(ctx: ServerContext, updateId: string, fallback: NetworkSnapshot | null, signal?: AbortSignal): Promise<PrivacyRow> {
    const askedAt = new Date(this.options.now()).toISOString();
    let snapshot: NetworkSnapshot | null;
    let current = true;
    try {
      snapshot = await ctx.network.snapshot();
    } catch (error) {
      snapshot = fallback;
      current = false;
      if (!snapshot)
        throw new RouteError("internal", `The network status could not be read, so Sandtable does not know which units to ask: ${describe(error)}`);
    }
    const units = snapshot.units.filter(isParticipantUnit);
    const lookups = units.map((unit) => this.lookup(ctx, unit, current ? presenceOf(unit) : { kind: "active" }, updateId, signal));
    const transaction = this.transactionOf(updateId, units, lookups);
    const cells = await Promise.all(units.map(async (unit, i) => this.cell(ctx, unit, updateId, await (lookups[i] as Promise<Lookup>), transaction, signal)));
    const facts = await transaction;
    if (facts === null && units.length > 0 && (await Promise.all(lookups)).every((lookup) => lookup.kind === "not-found")) {
      throw new RouteError("not-found", `No participant unit holds an update with id ${updateId}, and Sandtable's index does not know it.`, { updateId });
    }
    return { updateId, transaction: facts, cells, askedAt };
  }

  // Asks one node for the update id, with the participant-wide filter.
  private async lookup(ctx: ServerContext, unit: UnitSnapshot, presence: UnitPresence, updateId: string, signal: AbortSignal | undefined): Promise<Lookup> {
    if (presence.kind !== "active") return { kind: "not-asked", reason: presence.reason };
    try {
      const update = await this.timed((options) => ctx.nodes.ledger(unit.id, READER).updateById(updateId, ANY_PARTY, options), signal);
      return update === null ? { kind: "not-found" } : { kind: "found", update: { ...update, header: headerOf(unit.id, update) } };
    } catch (error) {
      if (error instanceof NodeError && error.code === UPDATE_NOT_FOUND) return { kind: "not-found" };
      return { kind: "failed", reason: failure(error) };
    }
  }

  // What the transaction is: from the first node that returns it, or, when none does, from the index.
  private transactionOf(updateId: string, units: readonly UnitSnapshot[], lookups: readonly Promise<Lookup>[]): Promise<PrivacyTransaction | null> {
    return new Promise((resolve) => {
      let pending = lookups.length;
      const settle = (): void => {
        pending -= 1;
        if (pending <= 0) resolve(this.fromIndex(updateId));
      };
      if (pending === 0) resolve(this.fromIndex(updateId));
      lookups.forEach((lookup, i) => {
        void lookup.then((result) => {
          if (result.kind === "found") {
            const header = result.update.header;
            resolve({
              kind: header.kind,
              synchronizerId: header.synchronizerId,
              recordTime: header.recordTime,
              source: { from: "node", unit: (units[i] as UnitSnapshot).id },
            });
          }
          settle();
        });
      });
    });
  }

  private fromIndex(updateId: string): PrivacyTransaction | null {
    const header = this.index.findUpdate(updateId);
    if (!header || header.synchronizerId === "") return null;
    return { kind: header.kind, synchronizerId: header.synchronizerId, recordTime: header.recordTime, source: { from: "index", unit: header.unit } };
  }

  private async cell(
    ctx: ServerContext,
    unit: UnitSnapshot,
    updateId: string,
    lookup: Lookup,
    transaction: Promise<PrivacyTransaction | null>,
    signal: AbortSignal | undefined,
  ): Promise<PrivacyCellReport> {
    const report = { unit: unit.id, kind: unit.kind, instanceId: unit.instanceId };
    const evidence: CellEvidence = {
      lookup: null,
      conversion: null,
      firstUpdate: { kind: "unknown", reason: "not read" },
      hostedParties: null,
      unavailable: null,
    };
    switch (lookup.kind) {
      case "not-asked": {
        const cell = decideCell(placeholder(updateId), { ...evidence, unavailable: lookup.reason });
        return { ...report, cell, events: [], offset: null, evidence: [`Not asked: ${lookup.reason}`] };
      }
      case "failed": {
        const cell = decideCell(placeholder(updateId), { ...evidence, lookup });
        return { ...report, cell, events: [], offset: null, evidence: [`Looking the update id up failed: ${lookup.reason}`] };
      }
      case "found": {
        const update = lookup.update;
        const cell = decideCell(placeholder(updateId), { ...evidence, lookup });
        const events = privacyEvents(update.events);
        const lines = [`The node returned the update at its offset ${update.header.offset}, with ${events.length} event${events.length === 1 ? "" : "s"}.`];
        return { ...report, cell, events, offset: update.header.offset, evidence: lines };
      }
      case "not-found":
        break;
    }

    const lines = ["Looking the update id up: the node holds no update with this id for any party it hosts."];
    const facts = await transaction;
    if (facts === null) {
      const reason = "No participant returned this update and Sandtable's index does not hold it, so its record time is not known.";
      return { ...report, cell: { kind: "unknown", reason }, events: [], offset: null, evidence: lines };
    }
    const [conversion, first] = await Promise.all([this.convert(ctx, unit, facts, signal), this.firstUpdate(ctx, unit, facts.synchronizerId, signal)]);
    lines.push(describeConversion(conversion), describeFirst(first));
    const cell = decideCell(
      { updateId, synchronizerId: facts.synchronizerId, recordTime: facts.recordTime },
      { ...evidence, lookup: { kind: "not-found" }, conversion, firstUpdate: first },
    );
    return { ...report, cell, events: [], offset: null, evidence: lines };
  }

  private async convert(ctx: ServerContext, unit: UnitSnapshot, facts: PrivacyTransaction, signal: AbortSignal | undefined): Promise<Conversion> {
    try {
      return await this.timed((options) => ctx.nodes.ledger(unit.id, READER).recordTimeToOffset(facts.synchronizerId, facts.recordTime, options), signal);
    } catch (error) {
      return { kind: "failed", reason: failure(error) };
    }
  }

  // The record time of the participant's first update on the synchronizer: remembered, from the
  // index when it holds the participant's history from the start, or else from the node. The read
  // from the node is shared by every row that asks for the same participant at once, so it is not
  // cancelled with one of them: it finishes, and what it finds is remembered. Its requests have the
  // node's default time limits.
  private async firstUpdate(ctx: ServerContext, unit: UnitSnapshot, synchronizerId: string, signal: AbortSignal | undefined): Promise<FirstUpdate> {
    // The participant id names one participant for good. A unit removed and added again is a new one.
    const participant = unit.participantId ?? unit.instanceId;
    const key = participant === null ? null : `${unit.id}|${participant}|${synchronizerId}`;
    const known = key === null ? undefined : this.remembered.get(key);
    if (known) return { kind: "known", ...known, source: "remembered" };

    let reading = key === null ? undefined : this.reading.get(key);
    if (!reading) {
      reading = this.readFirst(ctx, unit, synchronizerId).then((first) => {
        if (first.kind === "known" && key !== null) this.remember(key, first);
        return first;
      });
      if (key !== null) {
        this.reading.set(key, reading);
        void reading.finally(() => this.reading.delete(key));
      }
    }
    try {
      // A read that outlasts the limit still finishes, and what it finds is remembered.
      const shared = reading;
      return await this.timed(() => shared, signal);
    } catch (error) {
      return { kind: "unknown", reason: failure(error) };
    }
  }

  private async readFirst(ctx: ServerContext, unit: UnitSnapshot, synchronizerId: string): Promise<FirstUpdate> {
    let after = 0;
    const index = this.index.currentInstance(unit.id, unit.instanceId);
    if (index && index.coveredAfter === 0 && index.readUpTo !== null) {
      const header = index.firstOn(synchronizerId);
      if (header) return known(header, "index");
      // The index holds every update up to readUpTo, and none of them is on this synchronizer.
      after = index.readUpTo;
    }
    try {
      const api: LedgerApi = ctx.nodes.ledger(unit.id, READER);
      const pruned = await api.latestPrunedOffset();
      if (pruned > after) {
        return { kind: "unknown", reason: `The node pruned its history up to offset ${pruned}, so its first update on the synchronizer cannot be read.` };
      }
      const size = this.options.firstUpdatePageSize;
      const start = after;
      for (let page = 0; page < this.options.firstUpdateMaxPages; page += 1) {
        const read = await api.updatesPage({ afterOffset: after, maxPageSize: size, filter: ANY_PARTY });
        const updates = [...read.updates].sort((a, b) => a.header.offset - b.header.offset);
        const hit = updates.find((update) => update.header.synchronizerId === synchronizerId);
        if (hit) return known(hit.header, "node");
        const last = updates[updates.length - 1];
        if (updates.length < size || !last) return { kind: "none" };
        after = last.header.offset;
      }
      const read = this.options.firstUpdateMaxPages * size;
      return { kind: "unknown", reason: `The node's first update on the synchronizer is not among the ${read} updates read after offset ${start}.` };
    } catch (error) {
      return { kind: "unknown", reason: failure(error) };
    }
  }

  private remember(key: string, first: { recordTime: string; offset: number }): void {
    this.remembered.delete(key);
    this.remembered.set(key, { recordTime: first.recordTime, offset: first.offset });
    while (this.remembered.size > this.options.rememberedFirstUpdates) {
      const oldest = this.remembered.keys().next().value;
      if (oldest === undefined) break;
      this.remembered.delete(oldest);
    }
  }

  // One question to a node, with the time limit. The question gets a signal that aborts when the
  // limit passes, with a NodeTimeout as its reason, or when `outer` aborts, so the node's request
  // is cancelled. The answer is waited for only until then, even from a node access that ignores
  // the signal.
  private async timed<T>(run: (options: LedgerCallOptions) => Promise<T>, outer: AbortSignal | undefined): Promise<T> {
    const ms = this.options.nodeTimeoutMs;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(new NodeTimeout(ms)), ms);
    const signal = outer === undefined ? limit.signal : AbortSignal.any([outer, limit.signal]);
    let stop = (): void => undefined;
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    aborted.catch(() => undefined);
    try {
      return await Promise.race([run({ signal }), aborted]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
}

export function createPrivacyRoute(deps: { gatherer: PrivacyGatherer; lastSnapshot(): NetworkSnapshot | null }): RegisteredRoute {
  return handler(ledgerRoutes.privacy, undefined, async ({ params, signal }, ctx) => deps.gatherer.row(ctx, params.updateId, deps.lastSnapshot(), signal));
}

// decideCell needs the transaction only when the node answered UPDATE_NOT_FOUND.
function placeholder(updateId: string): { updateId: string; synchronizerId: string; recordTime: string } {
  return { updateId, synchronizerId: "", recordTime: "" };
}

function known(header: UpdateHeader, source: "index" | "node"): FirstUpdate {
  return { kind: "known", recordTime: header.recordTime, offset: header.offset, source };
}

function failure(error: unknown): string {
  if (error instanceof NodeTimeout) return error.message;
  if (error instanceof NodeError) {
    if (error.reason === "unauthorized") return `The node refused Sandtable's reader user: ${describe(error)}`;
    if (error.reason === "unreachable") return `The node could not be reached: ${describe(error)}`;
  }
  return describe(error);
}

function describeConversion(conversion: Conversion): string {
  const prefix = "Converting the transaction's record time to an offset on this node:";
  switch (conversion.kind) {
    case "offset":
      return `${prefix} offset ${conversion.offset}, so the node has reached that time.`;
    case "not-observed-yet":
      return `${prefix} the node has not reached that time yet.`;
    case "not-found":
      return `${prefix} the node could not convert it.`;
    case "failed":
      return `${prefix} failed. ${conversion.reason}`;
  }
}

function describeFirst(first: FirstUpdate): string {
  switch (first.kind) {
    case "known": {
      const from = first.source === "index" ? "from Sandtable's index" : first.source === "node" ? "read from the node" : "remembered from an earlier read";
      return `The node's first update on the synchronizer: offset ${first.offset} at ${first.recordTime}, ${from}.`;
    }
    case "none":
      return "The node has no update on the synchronizer.";
    case "unknown":
      return `The node's first update on the synchronizer is not known. ${first.reason}`;
  }
}

function formatSeconds(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`;
}
