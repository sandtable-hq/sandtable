// ============================================================================
// PROVISIONAL CONTRACTS
//
// packages/contracts does not exist yet. PLAN.md section 10 drafts it after the
// M0 spike, and AGENTS.md says changes to it are proposed and reviewed on their
// own. Until then, every type the web shell shares with the daemon or with
// features lives in this one file, so the switch is one import change.
//
// - The vocabularies (statuses, step classes) follow PLAN.md sections 7.3 to 7.5.
// - The interfaces follow PLAN.md section 9 (`WebModule`) and 10.6 (control API).
// - Resource shapes, route paths, the events route, the error body, and the
//   token header are guesses for the UI's needs. Nothing on the daemon side
//   implements them yet. They are not validated at run time.
//
// Do not import this file from features. They will import packages/contracts.
// ============================================================================

import type { ComponentType } from "react";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** PLAN.md section 7.3. Must match the kit's list: see app/vocabulary.ts. */
export type ObservedStatus =
  "absent" | "creating" | "joining" | "removing" | "running" | "degraded" | "stopped" | "interrupted" | "failed" | "orphaned" | "stray" | "unknown";

/** PLAN.md section 7.4. */
export type StepClass = "safe" | "disruptive" | "destructive";

/** PLAN.md sections 7.4 and 7.5. "uncertain" is a step that cannot be probed and did not finish. */
export type PlanStepState = "pending" | "awaiting-approval" | "running" | "done" | "failed" | "uncertain" | "cancelled";

export type PlanState = "awaiting-approval" | "running" | "done" | "failed" | "cancelled";

/** PLAN.md section 6.1. */
export type UnitKindName = "sv" | "validator" | "synchronizer";

/** PLAN.md section 7.2. In the shared layout a stopped validator is parked. */
export type RunIntent = "running" | "stopped";

export type LayoutName = "shared" | "isolated";

// ---------------------------------------------------------------------------
// Core resources: /api/network, /api/plans (PLAN.md section 10.6)
// ---------------------------------------------------------------------------

export interface NetworkSnapshot {
  name: string;
  instanceId: string;
  layout: LayoutName;
  /** Hash of the canonical spec (PLAN.md section 7.4). */
  specRevision: string;
  /** When the daemon derived this status. Status is derived, never stored as truth. */
  observedAt: string;
  hosts: HostSnapshot[];
  units: UnitSnapshot[];
  links: LinkSnapshot[];
}

/** A process that runs units. In the shared layout: canton, splice, postgres. */
export interface HostSnapshot {
  name: string;
  status: ObservedStatus;
  /** Unit ids it runs. */
  units: string[];
}

export interface UnitSnapshot {
  id: string;
  /** Null until the unit is first created. */
  instanceId: string | null;
  kind: UnitKindName;
  status: ObservedStatus;
  /** Why the status is what it is, such as the probe that fails. */
  statusDetail: string | null;
  intent: RunIntent;
  inSpec: boolean;
  /** Hosts this unit runs in, for status and logs. */
  hosts: string[];
  /** First port of the unit's block of 100 (PLAN.md section 6.5). */
  portBase: number | null;
  endpoints: Endpoint[];
}

export interface Endpoint {
  name: string;
  /** host:port for gRPC, a URL for HTTP. Always loopback. */
  address: string;
  protocol: "http" | "grpc";
  /** "none" is shown as a warning: the Admin API has no auth (PLAN.md sections 6.6 and 12). */
  auth: "token" | "none";
}

export interface LinkSnapshot {
  /** The validator. */
  from: string;
  /** The SV or a synchronizer unit. */
  to: string;
  state: "connected" | "disconnected" | "unknown";
}

export interface Plan {
  id: string;
  title: string;
  /** The spec revision the plan was made for. A new revision cancels approvals that have not started. */
  specRevision: string;
  createdAt: string;
  state: PlanState;
  steps: PlanStep[];
  /** Set when the layout says the plan restarts shared hosts. */
  restart: PlanRestart | null;
  memory: MemoryEstimate | null;
  /** Unit ids the plan creates, so the view can show them before they exist. */
  adds: string[];
  /** Unit ids the plan removes. */
  removes: string[];
}

export interface PlanStep {
  id: string;
  class: StepClass;
  title: string;
  unit: string | null;
  interrupts: string | null;
  loses: string | null;
  state: PlanStepState;
}

export interface PlanRestart {
  hosts: string[];
  expectedSeconds: number;
  /** The step that restarts them. */
  stepId: string;
}

export interface MemoryEstimate {
  beforeMiB: number;
  afterMiB: number;
  limitMiB: number;
}

/** PLAN.md section 7.4: an approval names the steps and the spec revision. */
export interface Approval {
  specRevision: string;
  steps: string[];
}

/** Error body of every failed request. */
export interface ApiErrorBody {
  error: { code: string; message: string };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/** No path parameters. */
export type NoParams = Record<string, never>;

/**
 * A route the daemon serves. Path parameters are written `:name`. The type
 * parameters carry the parameter, body, and response types to the client.
 */
export interface RouteDef<Params, Body, Response> {
  method: HttpMethod;
  path: string;
  /** Type carrier only. Never set. */
  readonly types?: { params: Params; body: Body; response: Response };
}

export function route<Params = NoParams, Body = undefined, Response = unknown>(method: HttpMethod, path: string): RouteDef<Params, Body, Response> {
  return { method, path };
}

/** Routes the core owns. Features own routes under /api/<feature>. */
export const coreRoutes = {
  network: route<NoParams, undefined, NetworkSnapshot>("GET", "/api/network"),
  plans: route<NoParams, undefined, Plan[]>("GET", "/api/plans"),
  approvePlan: route<{ id: string }, Approval, Plan>("POST", "/api/plans/:id/approve"),
  cancelPlan: route<{ id: string }, undefined, Plan>("POST", "/api/plans/:id/cancel"),
} as const;

/** The Server-Sent Events stream. Each message's `event` is a topic, its `data` JSON. */
export const EVENTS_PATH = "/api/events";

/** Topics the core sends: a full snapshot of the resource each time it changes. */
export const CORE_TOPICS = { network: "network", plan: "plan" } as const;

/** Cache keys of the core resources. The shell keeps them current from the event stream. */
export const CORE_QUERY_KEYS = { network: "core/network", plans: "core/plans" } as const;

/** The header that carries the session token, on every request including the event stream. */
export const TOKEN_HEADER = "Authorization";
export function tokenHeaderValue(token: string): string {
  return `Bearer ${token}`;
}

// ---------------------------------------------------------------------------
// Web module interface (PLAN.md section 9)
// ---------------------------------------------------------------------------

export interface NavItem {
  label: string;
  /** Path prefix the module owns, such as "/network". */
  path: string;
  /** Lower comes first. */
  order: number;
  section: "main" | "development";
}

/** What `features/<name>/web` exports. */
export interface WebModule {
  name: string;
  nav: NavItem;
  /** Loaded the first time the module's path is opened. */
  screen: () => Promise<Screen>;
}

export type Screen = ComponentType<ScreenProps>;

export interface ScreenProps {
  ctx: WebContext;
  route: ScreenRoute;
}

export interface ScreenRoute {
  /** The module's nav path. */
  base: string;
  /** The path below the base, "/" at the base itself. */
  rest: string;
  search: string;
}

// ---------------------------------------------------------------------------
// Services a screen receives (AGENTS.md: shared behavior arrives through context)
// ---------------------------------------------------------------------------

export interface WebContext {
  api: ApiClient;
  events: EventHub;
  cache: QueryCache;
  /** Reads a cache entry and loads it when missing or stale. A hook: call it unconditionally. */
  useQuery<T>(key: string, load: (signal: AbortSignal) => Promise<T>, options?: QueryOptions): QueryResult<T>;
  /** The state of the event stream. A hook. */
  useStreamState(): StreamState;
  navigate(to: string, options?: { replace?: boolean }): void;
}

export type CallInput<Params, Body> = (Params extends NoParams ? { params?: NoParams } : { params: Params }) &
  (undefined extends Body ? { body?: undefined } : { body: Body }) & { signal?: AbortSignal | undefined };

export interface ApiClient {
  call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response>;
}

export type StreamState = "connecting" | "open" | "reconnecting" | "unauthorized" | "closed";

export interface EventHub {
  /** Calls the handler with the parsed JSON data of every message on the topic. */
  subscribe(topic: string, handler: (data: unknown) => void): () => void;
  getState(): StreamState;
  subscribeState(listener: () => void): () => void;
}

export type QueryStatus = "idle" | "loading" | "ready" | "error";

/**
 * One cached resource. After a failed refresh, `data` keeps the last value
 * that arrived and `error` says why it is not fresh: a failed read is shown as
 * unknown, never as absent (PLAN.md section 2, principle 5).
 */
export interface QueryEntry<T> {
  status: QueryStatus;
  data: T | undefined;
  error: unknown;
  /** Milliseconds since the epoch when data last arrived. */
  updatedAt: number | null;
  fetching: boolean;
  stale: boolean;
}

export interface QueryResult<T> extends QueryEntry<T> {
  refetch(): void;
}

export interface QueryOptions {
  enabled?: boolean;
}

export interface QueryCache {
  get<T>(key: string): QueryEntry<T>;
  subscribe(key: string, listener: () => void): () => void;
  fetch<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Promise<void>;
  set<T>(key: string, update: T | ((previous: T | undefined) => T)): void;
  invalidate(prefix: string): void;
}
