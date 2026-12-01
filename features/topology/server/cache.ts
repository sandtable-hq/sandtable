// A short cache in front of the reads. The nodes are the store (PLAN.md section 2, principle 5):
// this only keeps the daemon from asking every participant again for every request. Requests that
// arrive while a read runs share it. A refresh reads again, or joins a read already running.

import type { ServerContext } from "@sandtable/model";
import type { TopologySnapshot } from "../shared/index.ts";

export interface ReadCacheOptions<T> {
  // How long a snapshot answers requests before the nodes are read again.
  ttlMs: number;
  now: () => number;
  read: (ctx: ServerContext) => Promise<T>;
  // Called after a read whose content differs from the last one published.
  publish: (ctx: ServerContext, snapshot: T) => void;
  // The content of a snapshot without its read times, to tell whether anything changed.
  fingerprint: (snapshot: T) => string;
}

export interface ReadCache<T> {
  get(ctx: ServerContext): Promise<T>;
  refresh(ctx: ServerContext): Promise<T>;
}

export type TopologyCacheOptions = Omit<ReadCacheOptions<TopologySnapshot>, "fingerprint">;
export type TopologyCache = ReadCache<TopologySnapshot>;

export function fingerprint(snapshot: TopologySnapshot): string {
  return JSON.stringify({ parties: { ...snapshot.parties, readAt: "" }, vetting: { ...snapshot.vetting, readAt: "" } });
}

export function createTopologyCache(options: TopologyCacheOptions): TopologyCache {
  return createReadCache({ ...options, fingerprint });
}

// The M2 views and the M3 views each have one: they read different APIs and change at different
// rates.
export function createReadCache<T>(options: ReadCacheOptions<T>): ReadCache<T> {
  let current: { snapshot: T; at: number } | null = null;
  let inflight: Promise<T> | null = null;
  let published: string | null = null;

  function start(ctx: ServerContext): Promise<T> {
    if (inflight !== null) return inflight;
    const run = (async () => {
      try {
        const snapshot = await options.read(ctx);
        current = { snapshot, at: options.now() };
        const print = options.fingerprint(snapshot);
        if (print !== published) {
          published = print;
          options.publish(ctx, snapshot);
        }
        return snapshot;
      } finally {
        inflight = null;
      }
    })();
    inflight = run;
    return run;
  }

  return {
    get(ctx) {
      if (current !== null && options.now() - current.at < options.ttlMs) return Promise.resolve(current.snapshot);
      return start(ctx);
    },
    refresh(ctx) {
      return start(ctx);
    },
  };
}
