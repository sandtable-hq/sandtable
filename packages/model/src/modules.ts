// How a feature plugs into the daemon and the CLI (PLAN.md sections 9 and 13). A feature's
// `server/` exports a ServerModule. Its `shared/` declares routes with `route` and CLI commands with
// CliCommand, and the CLI builds its command table from those, without knowing the feature.

import type { z } from "zod";
import type { AgentAccess, ApiErrorCode, RouteAccess, RouteDef } from "./api.ts";
import type { CollectorStatus, UpdateHeader } from "./ledger.ts";
import type { Lock } from "./lock.ts";
import type { Env, LedgerToken, TokenRequest } from "./env.ts";
import type { NetworkSnapshot } from "./network.ts";
import type { NodeAccess } from "./nodes.ts";
import type { ChangeRequest, Plan } from "./plan.ts";
import type { NetworkSpec, Problem } from "./spec.ts";
import type { NetworkState } from "./state.ts";

// ---------------------------------------------------------------------------------------------
// Services a feature receives. Features never import each other: what they share is here.

export interface NetworkService {
  snapshot(): Promise<NetworkSnapshot>;
  // Follows the network without polling it: the listener gets the current snapshot soon after it
  // subscribes, then every snapshot that differs from the last one it got. The daemon derives one
  // snapshot for every subscriber and the event stream: after each step of a plan, and on an
  // interval while anyone follows, so crashes and outside changes are seen. A snapshot that cannot be
  // derived is not delivered, because an unknown network is not an empty one. Returns the
  // unsubscribe function.
  subscribe(listener: (snapshot: NetworkSnapshot) => void): () => void;
  spec(): Promise<NetworkSpec>;
  state(): Promise<Readonly<NetworkState>>;
  // sandtable.lock.json as it is on disk: what the daemon resolved for the spec, such as each seed
  // DAR's checksum and main package. Null before the first plan writes it. A lock that cannot be
  // read or is not valid throws, so a reader reports unknown, never an empty lock.
  lock(): Promise<Lock | null>;
  // The connection contract (env.ts), with each unit's admin token.
  env(): Promise<Env>;
  // A Ledger API token for a user on a unit that hosts a participant, as `POST /api/tokens` answers.
  // The user need not exist: the node refuses a token for a user it does not know when it is used.
  // Throws for a unit that does not exist yet or hosts no participant.
  token(request: TokenRequest): Promise<LedgerToken>;
  // Writes the changes into the spec and returns the plan for the new revision.
  change(request: ChangeRequest): Promise<Plan>;
}

export interface HeaderQuery {
  unit: string;
  beforeOffset?: number;
  limit: number;
  party?: string;
}

// Every feature's collectors, as they report through CollectorReport. Features read each other's
// collectors here, never through each other's modules.
export interface CollectorService {
  // The statuses every running collector last reported, in the order the collectors started.
  status(): CollectorStatus[];
  // Headers the collectors' indexes hold for a unit, newest first. Older history is read from the
  // node.
  headers(query: HeaderQuery): UpdateHeader[];
}

// What a collector reports into the daemon's CollectorService. The daemon gives each collector its
// own, so one collector never replaces another's statuses.
export interface CollectorReport {
  // The collector's statuses now, one per unit and source it reads. Each call replaces what the
  // collector reported before. Call it whenever a status changes.
  statuses(statuses: readonly CollectorStatus[]): void;
  // The index the collector keeps, which CollectorService.headers answers from. A collector without
  // an index never calls it.
  headers(source: (query: HeaderQuery) => UpdateHeader[]): void;
}

export interface EventPublisher {
  // Topic "<feature>/<name>"; data is sent as JSON.
  publish(topic: string, data: unknown): void;
}

export interface ServerContext {
  // Where the network's files are: the folder of sandtable.json and sandtable.lock.json, and the
  // network's state folder, .sandtable/<network>/. Features keep their own files under stateDir.
  paths: { specDir: string; stateDir: string };
  network: NetworkService;
  nodes: NodeAccess;
  collectors: CollectorService;
  events: EventPublisher;
  log(message: string): void;
}

// ---------------------------------------------------------------------------------------------
// Routes on the server side

export interface RouteRequest<Params, Body> {
  params: Params;
  body: Body;
  query: Record<string, string>;
  signal: AbortSignal;
}

// A route with its handler, with the types erased so modules can list handlers of every shape.
// Build one with `handler`, which keeps the types checked where it is written.
export interface RegisteredRoute {
  method: RouteDef<unknown, unknown, unknown>["method"];
  path: string;
  // Who may call it, as the route declares. Absent means the method's default (routeAccess).
  access?: RouteAccess;
  // Validates the request body before the handler sees it. Absent for routes without a body.
  body: z.ZodType | undefined;
  handle(request: RouteRequest<Record<string, string>, unknown>, ctx: ServerContext): Promise<unknown>;
}

export function handler<Params extends Record<string, string>, Body, Response>(
  route: RouteDef<Params, Body, Response>,
  body: z.ZodType<Body> | undefined,
  handle: (request: RouteRequest<Params, Body>, ctx: ServerContext) => Promise<Response>,
): RegisteredRoute {
  return {
    method: route.method,
    path: route.path,
    ...(route.access === undefined ? {} : { access: route.access }),
    body,
    // The daemon validates params against the path and the body with `body` before calling this.
    handle: (request, ctx) => handle(request as RouteRequest<Params, Body>, ctx),
  };
}

// Thrown by a handler to answer with one of the API's error codes, such as `not-found` for an unknown
// unit. The daemon turns it into the error body with the code's status from API_ERROR_STATUS. Any
// other error is `internal`.
export class RouteError extends Error {
  readonly code: ApiErrorCode;
  readonly details: unknown;
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "RouteError";
    this.code = code;
    this.details = details;
  }
}

export interface CollectorDef {
  name: string;
  // The daemon starts every collector once, when it starts listening, and aborts the signal when it
  // stops. `start` returns once the collector runs, and the collector keeps working in the
  // background until the signal aborts. It follows the network with `ctx.network.subscribe`, pauses
  // what it reads while a unit is stopped, and reports its statuses through `report`. A start that
  // throws is logged, and that collector does not run.
  start(ctx: ServerContext, signal: AbortSignal, report: CollectorReport): Promise<void>;
}

// Lets in callers other than the person's own session, each with its own bearer token. The daemon
// asks a module's credentials only for a token that is not the session token, after the module's
// init, and lets the request in when one of them names the agent. Answer from memory: it runs on
// every such request. An agent is held to its access level (callerMay), and never reaches routes
// for the session only.
export interface Credentials {
  // The agent the token belongs to, or null for a token this module did not issue.
  verify(token: string): { name: string; access: AgentAccess } | null;
}

// A long-lived service of a feature that is not a collector, such as listeners of its own. The
// daemon starts every service once, when it starts listening, after the collectors, and aborts the
// signal when it stops. `start` returns once the service runs, and the service keeps working in the
// background until the signal aborts. It may return a promise that settles once it has stopped after
// the abort, such as when its listeners have closed: the daemon's stop waits for it, so ports are
// free once the daemon has stopped. A start that throws is logged, and that service does not run.
export interface ServiceDef {
  name: string;
  start(ctx: ServerContext, signal: AbortSignal): Promise<{ stopped: Promise<void> } | void>;
}

// What `features/<name>/server` exports.
export interface ServerModule {
  name: string;
  routes: RegisteredRoute[];
  collectors?: CollectorDef[];
  services?: ServiceDef[];
  credentials?: Credentials;
  init?(ctx: ServerContext): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// CLI commands, declared in a feature's shared/

// How the CLI reads an argument's value:
//   string   the text as given
//   boolean  a flag: `--name` alone is true, `--name=false` (or `--name false`) is false. A
//            positional word must be true or false
//   list     comma-separated values, as a list in the body, or one query parameter each
//   json     parsed as JSON. Text that is not JSON is a usage error
//   file     a file path, made absolute against the directory the CLI runs in, so the daemon reads
//            the file the person meant
export const CLI_ARGUMENT_KINDS = ["string", "boolean", "list", "json", "file"] as const;
export type CliArgumentKind = (typeof CLI_ARGUMENT_KINDS)[number];

export interface CliArgument {
  name: string;
  description: string;
  required: boolean;
  // Where the value goes in the request.
  in: "path" | "query" | "body";
  // Takes every remaining word, so only the last argument may be variadic, and never a path one.
  // The values go in the body as a list, or in the query string once each. Each word is read by
  // `kind`; a variadic list joins every word's values.
  variadic?: boolean;
  // Without a kind, a body value that reads as JSON is parsed, and any other value is the text as
  // given; a path or query value is the text.
  kind?: CliArgumentKind;
}

export interface CliCommand {
  // Space-separated words, such as "deploy dar".
  name: string;
  summary: string;
  route: RouteDef<unknown, unknown, unknown> | { method: RouteDef<unknown, unknown, unknown>["method"]; path: string };
  arguments: CliArgument[];
}

// ---------------------------------------------------------------------------------------------
// Checks on an example, declared in a feature's shared/

// A check `sandtable check` runs on an example once its spec is valid, declared in a feature's
// shared/ as `exampleChecks`, next to its CLI commands. Its findings are warnings, said with their
// path in the spec: they never stop an example from opening. It reads the example's files only
// through `readText`, which answers null for a file that is missing, is not a regular file inside the
// example's folder, or cannot be read as text.
export interface ExampleCheck {
  name: string;
  run(example: { spec: NetworkSpec; readText(path: string): Promise<string | null> }): Promise<Problem[]>;
}
