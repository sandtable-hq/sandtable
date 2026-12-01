// How the network screen reads the core routes, and how it reads a failed call. Pure apart from the
// calls it is handed.
//
// The core resources live in the cache under the model's CORE_QUERY_KEYS, which the shell keeps
// current from the `network` and `plan` events. The loaders check a snapshot and plans in full with
// the model's run-time schemas, and the env and log lines by the shape the screen reads, and refuse
// anything else.

import {
  NetworkSnapshotSchema,
  PlanSchema,
  coreRoutes,
  type ApiClient,
  type Env,
  type LogLine,
  type NetworkSnapshot,
  type Plan,
  type Problem,
} from "@sandtable/model";

export const NETWORK_QUERY_KEYS = {
  env: "network/env",
  logs: (unitId: string) => `network/logs/${unitId}`,
} as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isNetworkSnapshot(value: unknown): value is NetworkSnapshot {
  return NetworkSnapshotSchema.safeParse(value).success;
}

export function isPlan(value: unknown): value is Plan {
  return PlanSchema.safeParse(value).success;
}

export function isEnv(value: unknown): value is Env {
  return (
    isObject(value) && typeof value.audience === "string" && Array.isArray(value.units) && value.units.every((u) => isObject(u) && typeof u.id === "string")
  );
}

export function isLogLines(value: unknown): value is LogLine[] {
  return Array.isArray(value) && value.every((l) => isObject(l) && typeof l.at === "string" && typeof l.host === "string" && typeof l.text === "string");
}

function badShape(what: string): Error {
  const error = new Error(`The daemon's ${what} does not have the expected shape.`);
  error.name = "BadResponse";
  return error;
}

export async function loadNetwork(api: ApiClient, signal: AbortSignal): Promise<NetworkSnapshot> {
  const parsed = NetworkSnapshotSchema.safeParse(await api.call(coreRoutes.network, { signal }));
  if (!parsed.success) throw badShape("network snapshot");
  return parsed.data;
}

export async function loadPlans(api: ApiClient, signal: AbortSignal): Promise<Plan[]> {
  const parsed = PlanSchema.array().safeParse(await api.call(coreRoutes.plans, { signal }));
  if (!parsed.success) throw badShape("plan list");
  return parsed.data;
}

export async function loadEnv(api: ApiClient, signal: AbortSignal): Promise<Env> {
  const data: unknown = await api.call(coreRoutes.env, { signal });
  if (!isEnv(data)) throw badShape("env");
  return data;
}

export async function loadLogs(api: ApiClient, unitId: string, signal: AbortSignal): Promise<LogLine[]> {
  const data: unknown = await api.call(coreRoutes.unitLogs, { params: { id: unitId }, signal });
  if (!isLogLines(data)) throw badShape("log");
  return data;
}

// ---------------------------------------------------------------------------------------------
// Failures

export interface CallFailure {
  // The model's error code, or one the shell's client found itself, such as "unreachable".
  code: string | null;
  message: string;
  // One line per problem the daemon listed, such as the problems of an invalid spec.
  problems: string[];
}

// A spec problem (`Problem` in the model) has a dotted path. A schema issue has a list.
function problemLine(value: unknown): string | null {
  if (!isObject(value) || typeof value.message !== "string") return null;
  const path: Problem["path"] = typeof value.path === "string" ? value.path : Array.isArray(value.path) ? value.path.map(String).join(".") : "";
  return path === "" ? value.message : `${path}: ${value.message}`;
}

/** Reads what the shell's client throws: an error with `code` and `details`, as the model's error body carries them. */
export function describeFailure(error: unknown): CallFailure {
  const fields = isObject(error) ? error : {};
  const code = typeof fields.code === "string" ? fields.code : null;
  const message = error instanceof Error ? error.message : String(error);
  const problems = Array.isArray(fields.details) ? fields.details.map(problemLine).filter((line): line is string => line !== null) : [];
  return { code, message, problems };
}

/** A sentence for a failed change, by its code. */
export function failureTitle(failure: CallFailure, action: string): string {
  switch (failure.code) {
    case "stale-revision":
      return `The spec changed since this view was loaded, so ${action} was not asked for. Look at the network again and retry.`;
    case "busy":
      return `Another operation holds the network, so ${action} was not asked for. Retry when it is done.`;
    case "invalid-spec":
      return `The daemon refused ${action}: it would make the spec invalid.`;
    case "unreachable":
      return `The daemon could not be reached, so ${action} was not asked for.`;
    default:
      return `The daemon refused ${action}.`;
  }
}
