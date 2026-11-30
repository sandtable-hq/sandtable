// Keeps the core resources in the cache current from the event stream. The
// daemon sends a full snapshot of a resource each time it changes.

import { CORE_QUERY_KEYS, CORE_TOPICS, type EventHub, type NetworkSnapshot, type Plan, type QueryCache } from "../provisional-contracts.ts";

// Shallow checks only: the provisional contracts have no run-time schema yet.
export function isNetworkSnapshot(value: unknown): value is NetworkSnapshot {
  const v = value as Partial<NetworkSnapshot> | null;
  return typeof v === "object" && v !== null && typeof v.name === "string" && Array.isArray(v.units) && Array.isArray(v.hosts) && Array.isArray(v.links);
}

export function isPlan(value: unknown): value is Plan {
  const v = value as Partial<Plan> | null;
  return typeof v === "object" && v !== null && typeof v.id === "string" && Array.isArray(v.steps);
}

/** Replaces the plan with the same id, or appends it. */
export function upsertPlan(plans: readonly Plan[] | undefined, plan: Plan): Plan[] {
  const list = plans ?? [];
  return list.some((p) => p.id === plan.id) ? list.map((p) => (p.id === plan.id ? plan : p)) : [...list, plan];
}

export function syncCoreResources(events: EventHub, cache: QueryCache, onBadData: (topic: string) => void = () => {}): () => void {
  const offNetwork = events.subscribe(CORE_TOPICS.network, (data) => {
    if (isNetworkSnapshot(data)) cache.set(CORE_QUERY_KEYS.network, data);
    else onBadData(CORE_TOPICS.network);
  });
  const offPlan = events.subscribe(CORE_TOPICS.plan, (data) => {
    if (isPlan(data)) cache.set<Plan[]>(CORE_QUERY_KEYS.plans, (plans) => upsertPlan(plans, data));
    else onBadData(CORE_TOPICS.plan);
  });
  return () => {
    offNetwork();
    offPlan();
  };
}
