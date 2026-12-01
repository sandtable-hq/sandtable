// Runs one update collector per participant unit instance. It follows the network snapshots the
// daemon delivers (NetworkService.subscribe), starts a collector for each new unit instance, tells
// each collector whether its unit is running, and marks removed instances as departed. It publishes
// collector statuses on the `ledger/collectors` topic, and reports them into the daemon's collector
// service.

import type {
  CollectorReport,
  CollectorStatus,
  EventPublisher,
  NetworkService,
  NetworkSnapshot,
  NodeAccess,
  UnitSnapshot,
  UpdateHeader,
} from "@sandtable/model";
import { LEDGER_TOPICS, type LedgerCollectorStatus, type LiveBatch } from "../shared/index.ts";
import { DEFAULT_COLLECTOR_OPTIONS, presenceOf, UnitCollector, type CollectorOptions } from "./collector.ts";
import type { LedgerIndex, UnitIndex } from "./store.ts";

export interface SupervisorOptions {
  // Status changes are published at most this often. 0 publishes every change at once.
  publishMs: number;
  collector: CollectorOptions;
  now(): number;
}

export const DEFAULT_SUPERVISOR_OPTIONS: SupervisorOptions = {
  publishMs: 500,
  collector: DEFAULT_COLLECTOR_OPTIONS,
  now: () => Date.now(),
};

// Updates per unit in one ledger/updates event, at most. The rest are counted as dropped.
export const MAX_LIVE_BATCH = 100;

export interface SupervisorDeps {
  network: NetworkService;
  nodes: NodeAccess;
  events: EventPublisher;
  log(message: string): void;
  // Where statuses and the index are reported into the daemon. Absent in tests that do not look.
  report?: CollectorReport;
}

// Units with a participant, which have updates to collect.
export function isParticipantUnit(unit: UnitSnapshot): boolean {
  return unit.kind === "sv" || unit.kind === "validator";
}

interface Slot {
  collector: UnitCollector;
  abort: AbortController;
  driven: boolean;
}

export class CollectorSupervisor {
  private readonly deps: SupervisorDeps;
  private readonly index: LedgerIndex;
  private readonly options: SupervisorOptions;
  private readonly slots = new Map<string, Slot>();
  private lastSnapshot: NetworkSnapshot | null = null;
  private snapshotFailing = false;
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private signal: AbortSignal | null = null;
  // Snapshots the subscription delivered. A snapshot read before one arrived is older than it.
  private delivered = 0;
  // Updates live collectors stored since the last publish, per unit instance.
  private readonly pendingLive = new Map<string, LiveBatch>();

  constructor(deps: SupervisorDeps, index: LedgerIndex, options: SupervisorOptions) {
    this.deps = deps;
    this.index = index;
    this.options = options;
  }

  get snapshot(): NetworkSnapshot | null {
    return this.lastSnapshot;
  }

  collector(unit: string): UnitCollector | null {
    return this.slots.get(unit)?.collector ?? null;
  }

  // Follows the network, reads it once, and starts the collector loops, which keep going in the
  // background until the signal aborts. Resolves once the first snapshot has been handled.
  async start(signal: AbortSignal): Promise<void> {
    this.signal = signal;
    signal.addEventListener("abort", () => this.shutdown(), { once: true });
    this.deps.report?.headers((query) => this.index.headers(query));
    const unsubscribe = this.deps.network.subscribe((snapshot) => this.follow(snapshot));
    signal.addEventListener("abort", unsubscribe, { once: true });
    if (signal.aborted) unsubscribe();
    await this.reconcile();
    for (const [, slot] of this.slots) if (!slot.driven) this.drive(slot);
  }

  // A snapshot the daemon delivered.
  private follow(snapshot: NetworkSnapshot): void {
    if (this.signal?.aborted) return;
    this.delivered += 1;
    this.snapshotFailing = false;
    this.apply(snapshot);
  }

  // Reads the network snapshot and brings the collectors in line with it. When the snapshot cannot
  // be read, every collector is left as it is: an unknown network is not an empty one.
  async reconcile(): Promise<boolean> {
    const before = this.delivered;
    let snapshot: NetworkSnapshot;
    try {
      snapshot = await this.deps.network.snapshot();
    } catch (error) {
      if (!this.snapshotFailing) this.deps.log(`ledger: the network status could not be read, collectors keep their units: ${message(error)}`);
      this.snapshotFailing = true;
      return false;
    }
    this.snapshotFailing = false;
    // Collection stopped while the snapshot was read.
    if (this.signal?.aborted) return false;
    // The daemon delivered a newer one meanwhile.
    if (this.delivered !== before) return true;
    this.apply(snapshot);
    return true;
  }

  apply(snapshot: NetworkSnapshot): void {
    this.lastSnapshot = snapshot;
    const at = new Date(this.options.now()).toISOString();
    const seen = new Set<string>();
    for (const unit of snapshot.units) {
      if (!isParticipantUnit(unit) || unit.instanceId === null) continue;
      let slot = this.slots.get(unit.id);
      if (slot && slot.collector.index.instanceId !== unit.instanceId) {
        this.stopSlot(unit.id, "The unit was removed and created again as a new instance.");
        slot = undefined;
      }
      if (!slot) slot = this.addSlot(this.index.instance(unit.id, unit.instanceId, at));
      slot.collector.setPresence(presenceOf(unit));
      seen.add(unit.id);
    }
    for (const unit of [...this.slots.keys()]) {
      if (seen.has(unit)) continue;
      this.stopSlot(unit, "The unit was removed.");
      this.index.depart(unit, at);
    }
    this.changed();
  }

  // Every unit's collector status, the same list the collectors route returns.
  statuses(): LedgerCollectorStatus[] {
    return listStatuses(this.index, this.lastSnapshot);
  }

  private addSlot(index: UnitIndex): Slot {
    const collector = new UnitCollector(index, this.deps.nodes, this.options.collector, {
      now: this.options.now,
      frontier: (synchronizerId, self) => this.frontier(synchronizerId, self),
      changed: () => this.changed(),
      stored: (ix, headers) => this.stored(ix, headers),
    });
    const slot: Slot = { collector, abort: new AbortController(), driven: false };
    this.slots.set(index.unit, slot);
    if (this.signal && !this.signal.aborted) this.drive(slot);
    return slot;
  }

  private stopSlot(unit: string, detail: string): void {
    const slot = this.slots.get(unit);
    if (!slot) return;
    this.slots.delete(unit);
    slot.abort.abort();
    slot.collector.stop("paused", detail);
  }

  private drive(slot: Slot): void {
    slot.driven = true;
    const signals = this.signal ? [this.signal, slot.abort.signal] : [slot.abort.signal];
    const signal = AbortSignal.any(signals);
    void (async () => {
      while (!signal.aborted) {
        let delay: number;
        try {
          delay = await slot.collector.step();
        } catch (error) {
          // step reports its own failures. This is a bug, so log it and keep going slowly.
          this.deps.log(`ledger: the collector for ${slot.collector.index.unit} failed: ${message(error)}`);
          delay = this.options.collector.backoffMaxMs;
        }
        await sleep(delay, signal);
      }
    })();
  }

  private shutdown(): void {
    for (const unit of [...this.slots.keys()]) this.stopSlot(unit, "Collection stopped with the network.");
    this.flush();
  }

  // The newest record time any other unit's node has reached on a synchronizer.
  private frontier(synchronizerId: string, self: UnitIndex): number | null {
    let newest: number | null = null;
    for (const [, slot] of this.slots) {
      const index = slot.collector.index;
      if (index === self) continue;
      const time = index.recordTimes[synchronizerId];
      const ms = time === undefined ? Number.NaN : Date.parse(time);
      if (!Number.isNaN(ms) && (newest === null || ms > newest)) newest = ms;
    }
    return newest;
  }

  private changed(): void {
    if (this.options.publishMs <= 0) {
      this.publish();
      return;
    }
    if (this.publishTimer !== null) return;
    this.publishTimer = setTimeout(() => this.flush(), this.options.publishMs);
    this.publishTimer.unref();
  }

  private flush(): void {
    if (this.publishTimer !== null) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.publish();
  }

  // Keeps the newest MAX_LIVE_BATCH per unit instance until the next publish, and counts the rest.
  private stored(index: UnitIndex, headers: readonly UpdateHeader[]): void {
    const key = `${index.unit}|${index.instanceId}`;
    const batch = this.pendingLive.get(key) ?? { unit: index.unit, instanceId: index.instanceId, headers: [], dropped: 0 };
    batch.headers.push(...headers);
    const over = batch.headers.length - MAX_LIVE_BATCH;
    if (over > 0) {
      batch.headers.splice(0, over);
      batch.dropped += over;
    }
    this.pendingLive.set(key, batch);
  }

  private publish(): void {
    const statuses = this.statuses();
    const batches = [...this.pendingLive.values()];
    this.pendingLive.clear();
    try {
      // New updates before the statuses that count them, so a view that follows both sees them first.
      for (const batch of batches) this.deps.events.publish(LEDGER_TOPICS.updates, batch);
      this.deps.events.publish(LEDGER_TOPICS.collectors, statuses);
    } catch (error) {
      this.deps.log(`ledger: collector statuses could not be published: ${message(error)}`);
    }
    this.deps.report?.statuses(statuses.filter((status) => !status.departed).map(modelStatus));
  }
}

// One status per participant unit in the snapshot, current or not yet collected, then units the
// index knows that the snapshot does not list, then departed instances.
export function listStatuses(index: LedgerIndex, snapshot: NetworkSnapshot | null): LedgerCollectorStatus[] {
  const statuses: LedgerCollectorStatus[] = [];
  const listed = new Set<UnitIndex>();
  for (const unit of snapshot?.units ?? []) {
    if (!isParticipantUnit(unit)) continue;
    const current = index.currentUnits().find((ix) => ix.unit === unit.id && ix.instanceId === unit.instanceId);
    if (current) {
      statuses.push(current.status());
      listed.add(current);
    } else {
      statuses.push(notCollected(unit));
    }
  }
  for (const ix of index.currentUnits()) if (!listed.has(ix)) statuses.push(ix.status());
  for (const ix of index.departedUnits()) statuses.push(ix.status());
  return statuses;
}

// The model's part of a status, which the daemon's collector service holds. Departed instances are
// left out there: the service answers for the units that exist.
export function modelStatus(status: LedgerCollectorStatus): CollectorStatus {
  return {
    unit: status.unit,
    source: status.source,
    state: status.state,
    lastOffset: status.lastOffset,
    coverageStartOffset: status.coverageStartOffset,
    recordTimes: { ...status.recordTimes },
    error: status.error,
  };
}

export function notCollected(unit: UnitSnapshot): LedgerCollectorStatus {
  const presence = presenceOf(unit);
  return {
    unit: unit.id,
    source: "updates",
    state: "idle",
    lastOffset: null,
    coverageStartOffset: null,
    recordTimes: {},
    error: null,
    instanceId: unit.instanceId,
    departed: false,
    headerCount: 0,
    ledgerEndOffset: null,
    prunedGap: null,
    detail: presence.kind === "active" ? "No collector is reading this unit yet." : presence.reason,
    updatedAt: null,
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    // A zero delay still yields, so a collector that is catching up does not starve the others.
    const timer = setTimeout(done, Math.max(0, ms));
    signal.addEventListener("abort", done, { once: true });
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
