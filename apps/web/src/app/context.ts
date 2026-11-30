import { useSyncExternalStore } from "react";
import { useQuery } from "../data/useQuery.ts";
import type { WebContext } from "../provisional-contracts.ts";
import type { Services } from "./services.ts";

/** The context every screen receives. Its hooks close over the shell's services. */
export function createWebContext(services: Services): WebContext {
  const { api, cache, events, router } = services;
  return {
    api,
    cache,
    events: events.hub,
    useQuery: (key, load, options) => useQuery(cache, key, load, options),
    useStreamState: () => useSyncExternalStore(events.hub.subscribeState, events.hub.getState),
    navigate: router.navigate,
  };
}
