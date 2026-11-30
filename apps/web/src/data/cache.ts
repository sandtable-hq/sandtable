// The UI data cache: one entry per key, read with useSyncExternalStore.
//
// Entries are immutable. A change replaces the entry, so a snapshot is the
// same object until something changes, which is what useSyncExternalStore
// needs. After a failed refresh the last data stays and the error is set
// next to it: a failed read is unknown, never absent.

import type { QueryCache, QueryEntry } from "../provisional-contracts.ts";

const IDLE: QueryEntry<never> = Object.freeze({
  status: "idle",
  data: undefined,
  error: undefined,
  updatedAt: null,
  fetching: false,
  stale: false,
});

interface Slot {
  entry: QueryEntry<unknown>;
  listeners: Set<() => void>;
  /** Bumped by `set`. A fetch that started before the bump does not overwrite newer data. */
  version: number;
  inflight: { promise: Promise<void>; controller: AbortController } | null;
}

export interface QueryCacheOptions {
  now?: () => number;
}

export function createQueryCache(options: QueryCacheOptions = {}): QueryCache {
  const now = options.now ?? Date.now;
  const slots = new Map<string, Slot>();

  function slot(key: string): Slot {
    let s = slots.get(key);
    if (!s) {
      s = { entry: IDLE, listeners: new Set(), version: 0, inflight: null };
      slots.set(key, s);
    }
    return s;
  }

  function update(s: Slot, patch: Partial<QueryEntry<unknown>>): void {
    s.entry = Object.freeze({ ...s.entry, ...patch });
    for (const listener of [...s.listeners]) listener();
  }

  return {
    get<T>(key: string): QueryEntry<T> {
      return (slots.get(key)?.entry ?? IDLE) as QueryEntry<T>;
    },

    subscribe(key, listener) {
      const s = slot(key);
      s.listeners.add(listener);
      return () => {
        s.listeners.delete(listener);
      };
    },

    fetch<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Promise<void> {
      const s = slot(key);
      if (s.inflight) return s.inflight.promise;
      const controller = new AbortController();
      const startedAt = s.version;
      update(s, { fetching: true, status: s.entry.status === "ready" || s.entry.status === "error" ? s.entry.status : "loading" });
      const promise = (async () => {
        try {
          const data = await load(controller.signal);
          if (s.version !== startedAt) {
            // Newer data arrived through `set` while this fetch ran. Keep it.
            update(s, { fetching: false });
            return;
          }
          update(s, { status: "ready", data, error: undefined, updatedAt: now(), fetching: false, stale: false });
        } catch (error) {
          update(s, { status: "error", error, fetching: false, stale: false });
        } finally {
          s.inflight = null;
        }
      })();
      s.inflight = { promise, controller };
      return promise;
    },

    set<T>(key: string, value: T | ((previous: T | undefined) => T)): void {
      const s = slot(key);
      const data = typeof value === "function" ? (value as (previous: T | undefined) => T)(s.entry.data as T | undefined) : value;
      s.version += 1;
      update(s, { status: "ready", data, error: undefined, updatedAt: now(), stale: false });
    },

    invalidate(prefix) {
      for (const [key, s] of slots) {
        if (key.startsWith(prefix) && s.entry.status !== "idle") update(s, { stale: true });
      }
    },
  };
}
