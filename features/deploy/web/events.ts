// What the deploy screen refetches when an event says something changed, whoever changed it: this
// tab, another tab, the CLI, or another feature. Pure: it takes the event hub and the cache, so it is
// tested under Node.

import type { EventHub, QueryCache } from "@sandtable/model";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import type { WatchStatus } from "../shared/watch.ts";

function isWatchStatus(data: unknown): data is WatchStatus {
  if (typeof data !== "object" || data === null) return false;
  const status = data as Partial<WatchStatus>;
  return typeof status.on === "boolean" && Array.isArray(status.dars) && Array.isArray(status.builds) && typeof status.dpm === "object";
}

export const QUERY_KEYS = {
  network: "deploy/network",
  dars: "deploy/dars",
  parties: "deploy/parties",
  users: "deploy/users",
  watch: "deploy/watch",
  packages: (unit: string) => `deploy/packages/${unit}`,
} as const;

// The permissions feature publishes here after it creates or deletes a user or changes its rights.
// Named by string, since features do not import each other.
export const PERMISSIONS_USERS_TOPIC = "permissions/users";

// Subscribes the screen's caches to the topics that change them. Returns the unsubscribe.
export function subscribeDeployEvents(events: Pick<EventHub, "subscribe">, cache: Pick<QueryCache, "invalidate" | "set">): () => void {
  const offs = [
    events.subscribe(DEPLOY_TOPICS.dars, () => {
      cache.invalidate(QUERY_KEYS.dars);
      cache.invalidate("deploy/packages/");
    }),
    events.subscribe(DEPLOY_TOPICS.parties, () => cache.invalidate(QUERY_KEYS.parties)),
    events.subscribe(DEPLOY_TOPICS.users, () => cache.invalidate(QUERY_KEYS.users)),
    // A user made or deleted on the permissions screen, or its rights changed, shows here too.
    events.subscribe(PERMISSIONS_USERS_TOPIC, () => cache.invalidate(QUERY_KEYS.users)),
    events.subscribe("network", () => cache.invalidate(QUERY_KEYS.network)),
    // Watch mode sends its whole status on every change, so the Watch tab follows a build as it runs.
    events.subscribe(DEPLOY_TOPICS.watch, (data) => {
      if (isWatchStatus(data)) cache.set(QUERY_KEYS.watch, data);
      else cache.invalidate(QUERY_KEYS.watch);
    }),
  ];
  return () => offs.forEach((off) => off());
}
