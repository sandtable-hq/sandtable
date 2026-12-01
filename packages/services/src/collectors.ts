// The collector service features read from (PLAN.md section 8). Each running collector reports
// into it through a CollectorReport of its own: its statuses, and the index its headers come from.
// The service answers with what every collector last reported. A collector that reported nothing
// yet is not listed, which callers show as no data collected, never as no data on the ledger.

import type { CollectorReport, CollectorService, CollectorStatus, HeaderQuery, UpdateHeader } from "@sandtable/model";

type HeaderSource = (query: HeaderQuery) => UpdateHeader[];

interface Reported {
  statuses: CollectorStatus[];
  headers: HeaderSource | null;
}

export class CollectorRegistry implements CollectorService {
  // Keyed by collector, in the order the collectors started.
  readonly #reported = new Map<string, Reported>();
  readonly #log: (message: string) => void;

  constructor(log: (message: string) => void = () => undefined) {
    this.#log = log;
  }

  // The report one collector is given. `name` is "<feature>/<collector>", and a second report for the
  // same name starts over, as a collector started again does.
  reporter(name: string): CollectorReport {
    const entry: Reported = { statuses: [], headers: null };
    this.#reported.delete(name);
    this.#reported.set(name, entry);
    return {
      statuses: (statuses) => {
        if (this.#reported.get(name) === entry) entry.statuses = statuses.map((status) => ({ ...status, recordTimes: { ...status.recordTimes } }));
      },
      headers: (source) => {
        if (this.#reported.get(name) === entry) entry.headers = source;
      },
    };
  }

  // Forgets what a collector reported, when it stops for good.
  forget(name: string): void {
    this.#reported.delete(name);
  }

  status(): CollectorStatus[] {
    return [...this.#reported.values()].flatMap((entry) => entry.statuses);
  }

  // Every index's headers for the unit, newest first. Offsets are the participant's own, so two
  // indexes holding the same offset hold the same update, and it is listed once.
  headers(query: HeaderQuery): UpdateHeader[] {
    const byOffset = new Map<number, UpdateHeader>();
    for (const [name, entry] of this.#reported) {
      if (entry.headers === null) continue;
      let headers: UpdateHeader[];
      try {
        headers = entry.headers(query);
      } catch (error) {
        this.#log(`collector ${name} could not list headers: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      for (const header of headers) if (!byOffset.has(header.offset)) byOffset.set(header.offset, header);
    }
    return [...byOffset.values()].sort((a, b) => b.offset - a.offset).slice(0, Math.max(0, query.limit));
  }
}
