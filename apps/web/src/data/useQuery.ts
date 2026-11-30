import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { QueryCache, QueryOptions, QueryResult } from "../provisional-contracts.ts";

/**
 * Reads one cache entry and loads it when it is missing or stale. The loader
 * may change on every render: the latest one is used.
 */
export function useQuery<T>(cache: QueryCache, key: string, load: (signal: AbortSignal) => Promise<T>, options: QueryOptions = {}): QueryResult<T> {
  const enabled = options.enabled ?? true;
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  const subscribe = useCallback((listener: () => void) => cache.subscribe(key, listener), [cache, key]);
  const getSnapshot = useCallback(() => cache.get<T>(key), [cache, key]);
  const entry = useSyncExternalStore(subscribe, getSnapshot);

  const needsLoad = enabled && !entry.fetching && (entry.status === "idle" || entry.stale);
  useEffect(() => {
    if (needsLoad) void cache.fetch(key, (signal) => loadRef.current(signal));
  }, [cache, key, needsLoad]);

  const refetch = useCallback(() => {
    void cache.fetch(key, (signal) => loadRef.current(signal));
  }, [cache, key]);

  return { ...entry, refetch };
}
