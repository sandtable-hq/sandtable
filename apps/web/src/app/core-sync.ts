// The core resources, `/api/network`, `/api/plans`, and `/api/env`, in the cache. The daemon sends a
// full snapshot on the `network`, `plan`, and `env` topics each time one changes, and the shell writes
// it into the cache, so every screen that reads these keys stays current without asking again.

import {
  CORE_QUERY_KEYS,
  CORE_TOPICS,
  EnvSchema,
  NetworkSnapshotSchema,
  PlanSchema,
  coreRoutes,
  type ApiClient,
  type Env,
  type EventHub,
  type NetworkSnapshot,
  type Plan,
  type QueryCache,
} from "@sandtable/model";
import { ApiError } from "../data/http.ts";

// Screens import the cache keys from the model; re-exported for the shell's own modules.
export { CORE_QUERY_KEYS };

// Checked in full with the model's run-time schemas, so a malformed snapshot or plan is refused
// instead of crashing a screen. Null when the value does not match. Fields the model does not name
// are dropped.
export function parseNetworkSnapshot(value: unknown): NetworkSnapshot | null {
  const parsed = NetworkSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parsePlan(value: unknown): Plan | null {
  const parsed = PlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseEnv(value: unknown): Env | null {
  const parsed = EnvSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function problemOf(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  const [issue] = error.issues;
  if (issue === undefined) return "";
  const path = issue.path.map(String).join(".");
  return ` At ${path === "" ? "the top" : path}: ${issue.message}.`;
}

/** Replaces the plan with the same id, or appends it. */
export function upsertPlan(plans: readonly Plan[] | undefined, plan: Plan): Plan[] {
  const list = plans ?? [];
  return list.some((p) => p.id === plan.id) ? list.map((p) => (p.id === plan.id ? plan : p)) : [...list, plan];
}

/** Loads `/api/network` and refuses an answer that does not match the model's snapshot schema. */
export async function loadNetwork(api: ApiClient, signal: AbortSignal): Promise<NetworkSnapshot> {
  const data: unknown = await api.call(coreRoutes.network, { signal });
  const parsed = NetworkSnapshotSchema.safeParse(data);
  if (!parsed.success) throw new ApiError(200, "bad-response", `The daemon's network snapshot does not have the expected shape.${problemOf(parsed.error)}`);
  return parsed.data;
}

/** Loads `/api/env`, the connection contract, and refuses an answer that does not match its schema. */
export async function loadEnv(api: ApiClient, signal: AbortSignal): Promise<Env> {
  const data: unknown = await api.call(coreRoutes.env, { signal });
  const parsed = EnvSchema.safeParse(data);
  if (!parsed.success) throw new ApiError(200, "bad-response", `The daemon's connection contract does not have the expected shape.${problemOf(parsed.error)}`);
  return parsed.data;
}

/** Loads `/api/plans` and refuses an answer that is not a list of plans. */
export async function loadPlans(api: ApiClient, signal: AbortSignal): Promise<Plan[]> {
  const data: unknown = await api.call(coreRoutes.plans, { signal });
  const parsed = PlanSchema.array().safeParse(data);
  if (!parsed.success) throw new ApiError(200, "bad-response", `The daemon's plan list does not have the expected shape.${problemOf(parsed.error)}`);
  return parsed.data;
}

export function syncCoreResources(events: EventHub, cache: QueryCache, onBadData: (topic: string) => void = () => {}): () => void {
  const offNetwork = events.subscribe(CORE_TOPICS.network, (data) => {
    const snapshot = parseNetworkSnapshot(data);
    if (snapshot !== null) cache.set(CORE_QUERY_KEYS.network, snapshot);
    else onBadData(CORE_TOPICS.network);
  });
  const offPlan = events.subscribe(CORE_TOPICS.plan, (data) => {
    const plan = parsePlan(data);
    if (plan !== null) cache.set<Plan[]>(CORE_QUERY_KEYS.plans, (plans) => upsertPlan(plans, plan));
    else onBadData(CORE_TOPICS.plan);
  });
  const offEnv = events.subscribe(CORE_TOPICS.env, (data) => {
    const env = parseEnv(data);
    if (env !== null) cache.set(CORE_QUERY_KEYS.env, env);
    else onBadData(CORE_TOPICS.env);
  });
  return () => {
    offNetwork();
    offPlan();
    offEnv();
  };
}
