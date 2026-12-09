// The daemon's control API (PLAN.md section 10.6): JSON over HTTP on 127.0.0.1, and Server-Sent
// Events. The core owns the routes below. Each feature owns routes under /api/<feature>, declared in
// its own shared/ folder with `route`.

import type { Env, LedgerToken, PublicEnv, TokenRequest } from "./env.ts";
import type { LogLine, NetworkSnapshot } from "./network.ts";
import type { Approval, ChangeRequest, Decision, Plan } from "./plan.ts";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

// No path parameters.
export type NoParams = Record<string, never>;

// Who may call a route (PLAN.md section 12). The person's own session may call every route. Other
// callers are agents a module lets in with their own tokens (Caller), each with an access level:
//   read     agents with read or operate access. The default for GET routes. A POST that only
//            reads, such as a query with a body, declares it
//   change   agents with operate access. The default for every other method
//   session  the person's own session only, never an agent: managing agents' tokens, for one
export const ROUTE_ACCESS = ["read", "change", "session"] as const;
export type RouteAccess = (typeof ROUTE_ACCESS)[number];

// A route. Path parameters are written `:name`. The type parameters carry the parameter, body,
// and response types to clients and handlers.
export interface RouteDef<Params, Body, Response> {
  method: HttpMethod;
  path: string;
  // Absent means the default for the method: see ROUTE_ACCESS.
  access?: RouteAccess;
  // Type carrier only. Never set.
  readonly types?: { params: Params; body: Body; response: Response };
}

export function route<Params = NoParams, Body = undefined, Response = unknown>(
  method: HttpMethod,
  path: string,
  access?: RouteAccess,
): RouteDef<Params, Body, Response> {
  return access === undefined ? { method, path } : { method, path, access };
}

// Who may call a route, with the method's default when it declares none.
export function routeAccess(route: { method: HttpMethod; access?: RouteAccess | undefined }): RouteAccess {
  return route.access ?? (route.method === "GET" ? "read" : "change");
}

// The access levels an agent's token can carry:
//   read     routes whose access is read: status, plans, logs, the ledger, topology, permissions
//   operate  also routes whose access is change: changing the network, deploying, submitting
//            commands, approving plans
export const AGENT_ACCESS = ["read", "operate"] as const;
export type AgentAccess = (typeof AGENT_ACCESS)[number];

// Who made a request: the person's own session, or an agent a module let in with its own token.
export type Caller = { kind: "session" } | { kind: "agent"; name: string; access: AgentAccess };

// Whether a caller may call a route of this access.
export function callerMay(caller: Caller, access: RouteAccess): boolean {
  if (caller.kind === "session") return true;
  if (access === "session") return false;
  return access === "read" || caller.access === "operate";
}

// The environment variable that carries an agent's token to Sandtable's MCP server.
export const AGENT_TOKEN_ENV = "SANDTABLE_AGENT_TOKEN";

// Routes the core owns.
export const coreRoutes = {
  network: route<NoParams, undefined, NetworkSnapshot>("GET", "/api/network"),
  // The connection contract (env.ts), with each unit's admin token. An admin token acts with every
  // right on its participant, so an agent needs operate access, as for minting a token.
  env: route<NoParams, undefined, Env>("GET", "/api/env", "change"),
  // The same contract without secrets: what an agent that may only read gets.
  publicEnv: route<NoParams, undefined, PublicEnv>("GET", "/api/env/public"),
  // A Ledger API token for a user on a unit that hosts a participant. It hands out that user's
  // rights, so its access is change, a POST's default: an agent needs operate access.
  token: route<NoParams, TokenRequest, LedgerToken>("POST", "/api/tokens"),
  // Writes changes into the spec file and returns the plan for the new revision.
  changeNetwork: route<NoParams, ChangeRequest, Plan>("POST", "/api/network/changes"),
  // Makes a plan from the spec file as it is on disk, after a hand edit.
  planFromSpec: route<NoParams, undefined, Plan>("POST", "/api/plans/from-spec"),
  // Makes a plan that deletes the network: its containers, volumes, and what state records of it.
  // For the person's session only: it deletes every node's data, so no agent may ask for it.
  destroyNetwork: route<NoParams, undefined, Plan>("POST", "/api/network/destroy", "session"),
  plans: route<NoParams, undefined, Plan[]>("GET", "/api/plans"),
  plan: route<{ id: string }, undefined, Plan>("GET", "/api/plans/:id"),
  approvePlan: route<{ id: string }, Approval, Plan>("POST", "/api/plans/:id/approve"),
  cancelPlan: route<{ id: string }, undefined, Plan>("POST", "/api/plans/:id/cancel"),
  // Decides what happens to a step that ended uncertain: rerun, mark done, or reset its unit.
  decideStep: route<{ id: string; step: string }, Decision, Plan>("POST", "/api/plans/:id/steps/:step/decision"),
  unitLogs: route<{ id: string }, undefined, LogLine[]>("GET", "/api/units/:id/logs"),
  // Who the request's token belongs to, and so what it may call.
  access: route<NoParams, undefined, Caller>("GET", "/api/access"),
} as const;

// Fills a route's path parameters.
export function pathOf(route: { path: string }, params: Record<string, string> = {}): string {
  return route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`missing path parameter ${name} for ${route.path}`);
    return encodeURIComponent(value);
  });
}

// The session token travels in this header on every request, the event stream included. It
// reaches the UI in the URL fragment the daemon prints or opens, never in a query string. The UI
// keeps it in session storage for the tab, never in local storage (answers the UI's question 4).
export const TOKEN_HEADER = "Authorization";
export function tokenHeaderValue(token: string): string {
  return `Bearer ${token}`;
}

// The fragment parameter that carries the token in the URL the daemon prints or opens:
// `http://127.0.0.1:<port>/#token=<token>`.
export const TOKEN_FRAGMENT_PARAM = "token";

// The Server-Sent Events stream. Each message's `event` is a topic and its `data` is JSON. Core
// topics carry a full snapshot of their resource each time it changes. Feature topics are named
// "<feature>/<name>".
export const EVENTS_PATH = "/api/events";
export const CORE_TOPICS = {
  // Data: NetworkSnapshot.
  network: "network",
  // Data: Plan, on every change of any plan.
  plan: "plan",
  // Data: Env, the same as GET /api/env, each time what it would answer changes: after a plan, a
  // seed step, or an edit of the spec. The daemon writes the same to .sandtable/<network>/env.json.
  env: "env",
} as const;

// Every failed request has this body.
export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string; details?: unknown };
}

export const API_ERROR_CODES = [
  "unauthorized",
  "forbidden-origin",
  // The token is valid, and does not allow this route: an agent's access level, or a route for the
  // person's own session only.
  "forbidden",
  "not-found",
  "invalid-request",
  // The spec changed since the request was made: approvals and changes name a revision.
  "stale-revision",
  // Another operation holds the network.
  "busy",
  // The change would make the spec invalid. `details` lists the problems.
  "invalid-spec",
  "node-unreachable",
  // A node answered, and refused or failed the request: rejected, a conflict, a token it does not
  // accept, or an answer Sandtable cannot read. `details` carries the NodeError's reason and
  // upstream code.
  "node-refused",
  "internal",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

// The HTTP status the daemon answers each error code with. Clients stop the event stream only on
// 401 and 403, so `unauthorized` and `forbidden-origin` must keep those.
export const API_ERROR_STATUS: Readonly<Record<ApiErrorCode, number>> = {
  unauthorized: 401,
  "forbidden-origin": 403,
  forbidden: 403,
  "not-found": 404,
  "invalid-request": 400,
  "stale-revision": 409,
  busy: 409,
  "invalid-spec": 422,
  "node-unreachable": 502,
  "node-refused": 502,
  internal: 500,
};

// The daemon accepts requests only from its own origin. In development, the Vite dev server's
// origin is allowed with the daemon's --dev-origin flag (answers the UI's question 6).
export const DEV_ORIGIN_FLAG = "--dev-origin";
