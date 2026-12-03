// The index of update headers (PLAN.md sections 8.2 and 8.5). Headers only, keyed by unit instance
// and offset, so a header delivered twice is stored once. The index is a cache: the node is the
// store, and anything the index does not hold is read from the node.
//
// Each unit instance's headers cover one contiguous range of offsets: the index holds every update
// the node returned with an offset above `coveredAfter` and at or below `readUpTo`. Eviction and a
// pruned gap move `coveredAfter` forward, so the range never has a hole.

import type { CollectorService, CollectorState, CollectorStatus } from "@sandtable/model";
import type { LedgerHeader } from "../shared/roots.ts";
import type { LedgerCollectorStatus } from "../shared/index.ts";

export interface IndexLimits {
  // Per unit instance. The oldest headers are evicted first.
  maxHeaders: number;
  // Per unit instance, measured as the length of each header's JSON.
  maxBytes: number;
  // Removed unit instances whose headers are kept. The oldest removal is dropped first.
  maxDeparted: number;
}

export const DEFAULT_LIMITS: IndexLimits = { maxHeaders: 20_000, maxBytes: 16 * 1024 * 1024, maxDeparted: 8 };

interface Entry {
  header: LedgerHeader;
  bytes: number;
}

export class UnitIndex {
  readonly unit: string;
  readonly instanceId: string;
  readonly limits: IndexLimits;
  departedAt: string | null = null;

  // Collector status, owned by the collector that reads this instance.
  state: CollectorState = "idle";
  error: string | null = null;
  detail: string | null = null;
  recordTimes: Record<string, string> = {};
  ledgerEndOffset: number | null = null;
  updatedAt: string | null = null;

  // Every update the node had at or below this offset has been read. Null before the first read.
  readUpTo: number | null = null;
  // The index holds every update read with an offset above this. Null before the first read.
  coveredAfter: number | null = null;
  prunedGap: { fromOffset: number; toOffset: number } | null = null;

  // Ascending.
  private readonly offsets: number[] = [];
  private readonly entries = new Map<number, Entry>();
  private bytes = 0;
  private readonly synchronizers = new Set<string>();

  constructor(unit: string, instanceId: string, limits: IndexLimits) {
    this.unit = unit;
    this.instanceId = instanceId;
    this.limits = limits;
  }

  get count(): number {
    return this.offsets.length;
  }

  // The first offset the index still holds.
  get coverageStartOffset(): number | null {
    return this.offsets[0] ?? null;
  }

  // Synchronizers seen in stored headers.
  get synchronizerIds(): string[] {
    return [...this.synchronizers];
  }

  has(offset: number): boolean {
    return this.entries.has(offset);
  }

  // Marks where reading starts, the first time.
  begin(afterOffset: number): void {
    if (this.coveredAfter === null) this.coveredAfter = afterOffset;
    if (this.readUpTo === null) this.readUpTo = afterOffset;
  }

  // Stores headers. Returns how many were new. A header at an offset already held, or at or below
  // the start of coverage, is ignored: offsets increase strictly per participant.
  store(headers: readonly LedgerHeader[]): number {
    let added = 0;
    for (const header of headers) {
      if (this.coveredAfter !== null && header.offset <= this.coveredAfter) continue;
      if (this.entries.has(header.offset)) continue;
      const entry = { header, bytes: JSON.stringify(header).length };
      this.entries.set(header.offset, entry);
      this.bytes += entry.bytes;
      this.insertOffset(header.offset);
      if (header.synchronizerId !== "") this.synchronizers.add(header.synchronizerId);
      added += 1;
    }
    this.evict();
    return added;
  }

  advance(offset: number): void {
    if (this.readUpTo === null || offset > this.readUpTo) this.readUpTo = offset;
  }

  // The node pruned offsets from `fromOffset` to `toOffset` before they were read. Coverage restarts
  // after them: headers before the gap are dropped, so the index never holds a range with a hole.
  restartAfterGap(fromOffset: number, toOffset: number): void {
    this.prunedGap = { fromOffset, toOffset };
    this.offsets.length = 0;
    this.entries.clear();
    this.bytes = 0;
    this.coveredAfter = toOffset;
    this.readUpTo = toOffset;
  }

  // Headers with an offset below `before` and above `after`, newest first, optionally only those a
  // party witnessed. `more` says whether the index holds older matching headers than the last one
  // returned, above `after`. Headers `hide` picks are skipped and counted in `hidden`, up to the
  // last one returned, or to `after` when there is no more.
  page(query: { before: number | null; after?: number | null; limit: number; party: string | null; hide?: (header: LedgerHeader) => boolean }): {
    headers: LedgerHeader[];
    more: boolean;
    hidden: number;
  } {
    const headers: LedgerHeader[] = [];
    const after = query.after ?? null;
    let hidden = 0;
    let i = query.before === null ? this.offsets.length - 1 : this.lastIndexBelow(query.before);
    for (; i >= 0; i -= 1) {
      const entry = this.entries.get(this.offsets[i] as number) as Entry;
      if (after !== null && entry.header.offset <= after) break;
      if (query.party !== null && !entry.header.witnesses.includes(query.party)) continue;
      if (headers.length === query.limit) return { headers, more: true, hidden };
      if (query.hide?.(entry.header) === true) {
        hidden += 1;
        continue;
      }
      headers.push(entry.header);
    }
    return { headers, more: false, hidden };
  }

  // The newest `limit` headers that match, newest first.
  newest(match: (header: LedgerHeader) => boolean, limit: number): LedgerHeader[] {
    const found: LedgerHeader[] = [];
    for (let i = this.offsets.length - 1; i >= 0 && found.length < limit; i -= 1) {
      const header = (this.entries.get(this.offsets[i] as number) as Entry).header;
      if (match(header)) found.push(header);
    }
    return found;
  }

  // Headers that match, oldest first, with an offset above `after` and below `before` when given.
  headersWhere(match: (header: LedgerHeader) => boolean, range: { after?: number | null; before?: number | null } = {}): LedgerHeader[] {
    const found: LedgerHeader[] = [];
    for (const offset of this.offsets) {
      if (range.after !== undefined && range.after !== null && offset <= range.after) continue;
      if (range.before !== undefined && range.before !== null && offset >= range.before) break;
      const header = (this.entries.get(offset) as Entry).header;
      if (match(header)) found.push(header);
    }
    return found;
  }

  // The oldest header the index holds on a synchronizer. It is the participant's first update there
  // only when coverage starts at the participant's beginning (`coveredAfter` is 0).
  firstOn(synchronizerId: string): LedgerHeader | null {
    for (const offset of this.offsets) {
      const header = (this.entries.get(offset) as Entry).header;
      if (header.synchronizerId === synchronizerId) return header;
    }
    return null;
  }

  // The header of an update id, when the index holds it.
  findUpdate(updateId: string): LedgerHeader | null {
    for (const entry of this.entries.values()) if (entry.header.updateId === updateId) return entry.header;
    return null;
  }

  status(): LedgerCollectorStatus {
    return {
      unit: this.unit,
      source: "updates",
      state: this.state,
      lastOffset: this.readUpTo,
      coverageStartOffset: this.coverageStartOffset,
      recordTimes: { ...this.recordTimes },
      error: this.error,
      instanceId: this.instanceId,
      departed: this.departedAt !== null,
      headerCount: this.count,
      ledgerEndOffset: this.ledgerEndOffset,
      prunedGap: this.prunedGap,
      detail: this.detail,
      updatedAt: this.updatedAt,
    };
  }

  private insertOffset(offset: number): void {
    const last = this.offsets[this.offsets.length - 1];
    if (last === undefined || offset > last) {
      this.offsets.push(offset);
      return;
    }
    this.offsets.splice(this.lastIndexBelow(offset) + 1, 0, offset);
  }

  // Index in `offsets` of the last offset below `bound`, or -1.
  private lastIndexBelow(bound: number): number {
    let low = 0;
    let high = this.offsets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.offsets[mid] as number) < bound) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  }

  private evict(): void {
    while (this.offsets.length > 0 && (this.offsets.length > this.limits.maxHeaders || this.bytes > this.limits.maxBytes)) {
      const offset = this.offsets.shift() as number;
      const entry = this.entries.get(offset) as Entry;
      this.entries.delete(offset);
      this.bytes -= entry.bytes;
      this.coveredAfter = offset;
    }
  }
}

// Every unit instance's index. Also answers the model's CollectorService, so the daemon can serve
// it if collectors report into a service of its own one day.
export class LedgerIndex implements CollectorService {
  readonly limits: IndexLimits;
  private readonly current = new Map<string, UnitIndex>();
  private readonly departed: UnitIndex[] = [];

  constructor(limits: Partial<IndexLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  // The index of a unit instance, created when first asked for. A new instance of a unit makes the
  // previous one departed.
  instance(unit: string, instanceId: string, at: string): UnitIndex {
    const existing = this.current.get(unit);
    if (existing && existing.instanceId === instanceId) return existing;
    if (existing) this.depart(unit, at);
    const returning = this.departed.findIndex((ix) => ix.unit === unit && ix.instanceId === instanceId);
    let index: UnitIndex;
    if (returning >= 0) {
      // Seen as removed, then reported again: a snapshot that left it out by mistake. Keep its data.
      index = this.departed.splice(returning, 1)[0] as UnitIndex;
      index.departedAt = null;
    } else {
      index = new UnitIndex(unit, instanceId, this.limits);
    }
    this.current.set(unit, index);
    return index;
  }

  depart(unit: string, at: string): void {
    const index = this.current.get(unit);
    if (!index) return;
    this.current.delete(unit);
    index.departedAt = at;
    this.departed.push(index);
    while (this.departed.length > this.limits.maxDeparted) this.departed.shift();
  }

  // The current instance of a unit, or its newest departed one.
  find(unit: string): UnitIndex | null {
    const current = this.current.get(unit);
    if (current) return current;
    for (let i = this.departed.length - 1; i >= 0; i -= 1) if (this.departed[i]?.unit === unit) return this.departed[i] as UnitIndex;
    return null;
  }

  currentUnits(): UnitIndex[] {
    return [...this.current.values()];
  }

  // The index of a unit's current instance, only when it is that instance.
  currentInstance(unit: string, instanceId: string | null): UnitIndex | null {
    const index = this.current.get(unit);
    return index && instanceId !== null && index.instanceId === instanceId ? index : null;
  }

  // The header of an update id from any instance's index, current ones first.
  findUpdate(updateId: string): LedgerHeader | null {
    for (const index of [...this.current.values(), ...[...this.departed].reverse()]) {
      const header = index.findUpdate(updateId);
      if (header) return header;
    }
    return null;
  }

  departedUnits(): UnitIndex[] {
    return [...this.departed];
  }

  statuses(): LedgerCollectorStatus[] {
    return [...this.currentUnits(), ...this.departed].map((index) => index.status());
  }

  // CollectorService
  status(): CollectorStatus[] {
    return this.statuses();
  }

  headers(query: { unit: string; beforeOffset?: number; limit: number; party?: string }): LedgerHeader[] {
    const index = this.find(query.unit);
    if (!index) return [];
    return index.page({ before: query.beforeOffset ?? null, limit: query.limit, party: query.party ?? null }).headers;
  }
}
