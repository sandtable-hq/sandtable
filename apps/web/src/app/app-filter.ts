// The app filter in the shell (PLAN.md v6, phase A8): the apps `?app=` selects, with the network's
// apps from its snapshot and the party ids its env resolved, both kept current by the event stream.

import { useMemo, useSyncExternalStore } from "react";
import { appFilterOf, appsInSearch, searchWithApps, type AppFilter } from "@sandtable/model";
import { useQuery } from "../data/useQuery.ts";
import { CORE_QUERY_KEYS, loadEnv, loadNetwork } from "./core-sync.ts";
import type { Services } from "./services.ts";

/** The filter as the address holds it now. A hook. */
export function useShellAppFilter(services: Services): AppFilter {
  const network = useQuery(services.cache, CORE_QUERY_KEYS.network, (signal) => loadNetwork(services.api, signal));
  const env = useQuery(services.cache, CORE_QUERY_KEYS.env, (signal) => loadEnv(services.api, signal));
  const location = useSyncExternalStore(services.router.subscribe, services.router.getSnapshot);
  const apps = network.data?.apps;
  const resolved = env.data ?? null;
  const wanted = location.search;
  return useMemo(() => appFilterOf(apps ?? [], resolved, appsInSearch(wanted)), [apps, resolved, wanted]);
}

/** The ids selected after toggling one: added when it was not selected, taken away when it was. */
export function toggledApps(filter: Pick<AppFilter, "selected" | "unknown">, id: string): string[] {
  const current = [...filter.selected, ...filter.unknown];
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

/** Changes the filter where the person is: the same screen, with these apps. */
export function setApps(services: Services, apps: readonly string[]): void {
  const { pathname, search } = services.router.getSnapshot();
  services.router.navigate(`${pathname}${searchWithApps(search, apps)}`, { keepApps: false });
}
