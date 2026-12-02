// How a feature plugs into the web app (PLAN.md section 9), and the services a screen receives.
// Without a React dependency: the shell sets the screen type, `WebModule<Screen>` (answers the UI's question
// 5). Hooks such as `useQuery` live on the screen context, so features use them without importing
// apps/web (answers the UI's question 3).

import type { NoParams, RouteDef } from "./api.ts";
import type { AppFilter } from "./apps.ts";

// Cache keys of the core resources. The shell writes every `network`, `plan`, and `env` event into
// these entries, so a feature screen that reads the network, the plans, or the env with these keys
// stays current without asking again.
export const CORE_QUERY_KEYS = { network: "core/network", plans: "core/plans", env: "core/env" } as const;

export interface NavItem {
  label: string;
  // Path prefix the module owns, such as "/network".
  path: string;
  // Lower comes first.
  order: number;
  section: "main" | "development";
}

// What `features/<name>/web` exports. The shell supplies Screen, a React component type.
export interface WebModule<Screen> {
  name: string;
  nav: NavItem;
  // Loaded the first time the module's path is opened.
  screen: () => Promise<Screen>;
}

export interface ScreenProps {
  ctx: WebContext;
  route: ScreenRoute;
}

export interface ScreenRoute {
  // The module's nav path.
  base: string;
  // The path below the base, "/" at the base itself.
  rest: string;
  search: string;
}

export interface WebContext {
  api: ApiClient;
  events: EventHub;
  cache: QueryCache;
  // Reads a cache entry and loads it when missing or stale. A hook: call it unconditionally.
  useQuery<T>(key: string, load: (signal: AbortSignal) => Promise<T>, options?: QueryOptions): QueryResult<T>;
  // The state of the event stream. A hook.
  useStreamState(): StreamState;
  // The app filter the address holds, `?app=` (apps.ts), with the network's apps and the party ids
  // its env resolved. The shell keeps it current. A hook.
  useAppFilter(): AppFilter;
  // Goes to `to`, a path or a search. The app filter is kept: a `to` that names no `app` gets the
  // current ones, so a screen that writes its own search never has to carry them.
  navigate(to: string, options?: { replace?: boolean }): void;
}

// `query` becomes the URL's query string; the server sees it as `RouteRequest.query`. Never put the
// session token or other secrets in it.
export type CallInput<Params, Body> = (Params extends NoParams ? { params?: NoParams } : { params: Params }) &
  (undefined extends Body ? { body?: undefined } : { body: Body }) & {
    query?: Record<string, string> | undefined;
    signal?: AbortSignal | undefined;
  };

export interface ApiClient {
  call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response>;
}

export type StreamState = "connecting" | "open" | "reconnecting" | "unauthorized" | "closed";

export interface EventHub {
  // Calls the handler with the parsed JSON data of every message on the topic.
  subscribe(topic: string, handler: (data: unknown) => void): () => void;
  getState(): StreamState;
  subscribeState(listener: () => void): () => void;
}

export type QueryStatus = "idle" | "loading" | "ready" | "error";

// One cached resource. After a failed refresh, `data` keeps the last value that arrived and
// `error` says why it is not fresh: a failed read is shown as unknown, never as absent.
export interface QueryEntry<T> {
  status: QueryStatus;
  data: T | undefined;
  error: unknown;
  // Milliseconds since the epoch when data last arrived.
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
