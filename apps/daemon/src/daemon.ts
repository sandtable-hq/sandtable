// The daemon (PLAN.md sections 9, 10.6, and 12): an HTTP server on 127.0.0.1 that serves the control
// API, the event stream, feature modules, and the built web app. It wires the packages together and
// holds no logic of its own: everything it serves comes from a NetworkController and the modules.

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import {
  AGENT_ACCESS,
  CORE_TOPICS,
  EVENTS_PATH,
  NETWORK_NAME,
  callerMay,
  coreRoutes,
  routeAccess,
  type Caller,
  type CollectorService,
  type Endpoint,
  type Layout,
  type NodeAccess,
  type Plan,
  type RouteRequest,
  type RuntimeDriver,
  type ServerContext,
  type ServerModule,
} from "@sandtable/model";
import { install } from "@sandtable/install";
import {
  CollectorRegistry,
  EventBus,
  NetworkController,
  isFinal,
  type NetworkOptions,
  type StackInput,
  type TokenIssuer,
  type UnitKinds,
} from "@sandtable/services";
import {
  acquireGuard,
  ensureStateRoot,
  networkPaths,
  projectPaths,
  readSpec,
  removeDaemonInfo,
  writeDaemonInfo,
  type DaemonInfo,
  type Guard,
} from "@sandtable/store";
import { coreHandlers } from "./core-routes.ts";
import { ApiError, errorResponse } from "./errors.ts";
import { mountModules } from "./modules.ts";
import { Router } from "./router.ts";
import { LISTEN_HOST, allowedHosts, allowedOrigins, bearerOf, newSessionToken, normalizeOrigin, tokenMatches } from "./security.ts";
import { serveStatic } from "./static.ts";

export interface DaemonDeps {
  // The project directory: sandtable.json, sandtable.lock.json, and .sandtable/.
  root: string;
  // The spec file, when it is not <root>/sandtable.json.
  spec?: string;
  layout: Layout;
  kinds: UnitKinds;
  driver: RuntimeDriver;
  // Node access, or a function that builds it from the network's own lookups: where each unit's
  // endpoints are, and which unit is the sv.
  nodes: NodeAccess | ((lookup: NodeLookup) => NodeAccess);
  tokens: TokenIssuer;
  // Loads the stack manifest the spec names.
  stack: (id: string) => Promise<StackInput>;
  // Where the stack's pinned upstream files are, for the layout.
  upstreamDir: (stack: StackInput) => string;
  // Feature server modules, from discoverServerModules or given by a test.
  modules?: ServerModule[];
  // The built web app. Defaults to apps/web/dist in the repository or the installed package
  // (packages/install). Null serves no web app.
  webDist?: string | null;
  // The one extra origin allowed, such as the web dev server's.
  devOrigin?: string | null;
  // 0 picks a free port.
  port?: number;
  // A fixed session token, for tests. Otherwise a new random one per start.
  token?: string;
  // How often status is polled while an event stream is open, and how often the stream gets a
  // keep-alive comment.
  pollIntervalMs?: number;
  heartbeatMs?: number;
  // How often crashed hosts are looked for, to start them again (PLAN.md section 7.8). 0 turns it
  // off. Default 15 seconds.
  superviseIntervalMs?: number;
  // Largest request body accepted, and larger limits for routes that need them, keyed
  // "<METHOD> <path>" as the route declares it.
  maxBodyBytes?: number;
  bodyLimits?: Record<string, number>;
  network?: NetworkOptions;
  now?: () => Date;
  newId?: (prefix: string) => string;
  log?: (message: string) => void;
}

export interface Daemon {
  start(): Promise<DaemonInfo>;
  stop(): Promise<void>;
  // Set once started.
  readonly info: DaemonInfo | null;
  readonly network: NetworkController | null;
  // What every feature's collectors last reported.
  readonly collectors: CollectorService;
}

// DARs travel base64 in JSON until binary bodies exist.
export const DEFAULT_BODY_LIMITS: Readonly<Record<string, number>> = { "POST /api/deploy/dars": 48 * 1024 * 1024 };

// What node access needs from the network, answered from memory on every request.
export interface NodeLookup {
  endpoints(unit: string): readonly Endpoint[];
  svUnit(): string;
  // Ids of the units state knows.
  units(): string[];
}

export function createDaemon(deps: DaemonDeps): Daemon {
  const log = deps.log ?? ((message: string) => console.error(message));
  const token = deps.token ?? newSessionToken();
  const devOrigin = deps.devOrigin === undefined || deps.devOrigin === null ? null : normalizeOrigin(deps.devOrigin);
  const webDist = deps.webDist === undefined ? install.webDist : deps.webDist;
  const maxBodyBytes = deps.maxBodyBytes ?? 1024 * 1024;
  const project = { ...projectPaths(deps.root), ...(deps.spec !== undefined ? { spec: resolve(deps.spec) } : {}) };
  const modules = deps.modules ?? [];
  const bodyLimits: Record<string, number> = { ...DEFAULT_BODY_LIMITS, ...deps.bodyLimits };

  let info: DaemonInfo | null = null;
  let network: NetworkController | null = null;
  let guard: Guard | null = null;
  let server: Server | null = null;
  let daemonFile: string | null = null;
  const bus = new EventBus();
  const streams = new Set<ServerResponse>();
  // Aborted when the daemon stops: every collector and service runs until then.
  const collectors = new AbortController();
  // What the stop waits for: each started service's own stop.
  const servicesStopped: Promise<void>[] = [];
  // Every feature's collectors report here, and every feature reads them here.
  const registry = new CollectorRegistry(log);
  let supervision: ReturnType<typeof setInterval> | null = null;
  const router = new Router();
  const contexts = new Map<string | null, ServerContext>();
  // Node access may be built from lookups into the network, which exists only once started.
  const lookup: NodeLookup = {
    endpoints: (unit) => {
      if (network === null) throw new Error("the daemon is not running");
      return network.endpointsOf(unit);
    },
    svUnit: () => network?.svUnit() ?? "",
    units: () => Object.keys(network?.engine.state?.units ?? {}),
  };
  const nodes: NodeAccess = typeof deps.nodes === "function" ? deps.nodes(lookup) : deps.nodes;

  async function networkName(): Promise<string> {
    const specPath = project.spec;
    const read = await readSpec(specPath);
    if (read.ok) return read.spec.name;
    // A spec with problems still names its network when the name itself is fine, so the daemon can
    // start and report the problems.
    const raw = read.raw as { name?: unknown } | undefined;
    if (typeof raw?.name === "string" && NETWORK_NAME.test(raw.name)) return raw.name;
    throw new Error(`${specPath} cannot be used:\n${read.problems.map((problem) => `  ${problem.path || "(spec)"}: ${problem.message}`).join("\n")}`);
  }

  async function stackFor(): Promise<StackInput> {
    const read = await readSpec(project.spec);
    const raw = read.raw as { stack?: unknown } | undefined;
    const id = read.ok ? read.spec.stack : typeof raw?.stack === "string" ? raw.stack : null;
    if (id === null) throw new Error("the spec names no stack");
    return deps.stack(id);
  }

  async function start(): Promise<DaemonInfo> {
    if (info !== null) return info;
    const name = await networkName();
    const paths = networkPaths(deps.root, name);
    await ensureStateRoot(deps.root);
    guard = await acquireGuard(paths.guard);
    try {
      const stack = await stackFor();
      network = await NetworkController.open(
        {
          project,
          network: paths,
          layout: deps.layout,
          kinds: deps.kinds,
          driver: deps.driver,
          nodes,
          stack,
          upstreamDir: deps.upstreamDir(stack),
          tokens: deps.tokens,
          now: deps.now ?? (() => new Date()),
          newId: deps.newId ?? ((prefix) => `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 12)}`),
          log,
        },
        bus,
        { ...(deps.pollIntervalMs === undefined ? {} : { followIntervalMs: deps.pollIntervalMs }), ...deps.network },
      );
      const services = network;
      const contextFor = (owner: string | null): ServerContext => ({
        network: services,
        nodes,
        collectors: registry,
        events: owner === null ? bus : bus.scoped(owner),
        log: (message) => log(owner === null ? message : `[${owner}] ${message}`),
        paths: { specDir: dirname(project.spec), stateDir: paths.dir },
      });
      contexts.set(null, contextFor(null));
      for (const route of coreHandlers(services)) router.add(route, null);
      mountModules(router, modules);
      for (const module of modules) {
        const context = contextFor(module.name);
        contexts.set(module.name, context);
        await module.init?.(context);
      }

      server = createServer((request, response) => {
        void handle(request, response);
      });
      const listening = server;
      await new Promise<void>((resolveListen, reject) => {
        listening.once("error", reject);
        listening.listen(deps.port ?? 0, LISTEN_HOST, () => resolveListen());
      });
      const port = (listening.address() as AddressInfo).port;
      info = { pid: process.pid, network: name, port, url: `http://${LISTEN_HOST}:${port}`, token, startedAt: new Date().toISOString() };
      hosts = allowedHosts(port);
      origins = allowedOrigins(port, devOrigin);
      daemonFile = paths.daemon;
      await writeDaemonInfo(paths.daemon, info);

      // Collectors run for as long as the daemon does. Each follows the network itself and reports
      // into the registry under "<feature>/<collector>".
      for (const module of modules) {
        for (const collector of module.collectors ?? []) {
          const context = contexts.get(module.name);
          if (context === undefined) continue;
          const name = `${module.name}/${collector.name}`;
          collector.start(context, collectors.signal, registry.reporter(name)).catch((error: unknown) => {
            registry.forget(name);
            log(`[${module.name}] collector ${collector.name} did not start: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
      }
      // Then the modules' other long-lived services. The stop waits for each one's listeners to close.
      for (const module of modules) {
        for (const service of module.services ?? []) {
          const context = contexts.get(module.name);
          if (context === undefined) continue;
          try {
            const started = await service.start(context, collectors.signal);
            if (started !== undefined) servicesStopped.push(started.stopped.catch(() => undefined));
          } catch (error) {
            log(`[${module.name}] service ${service.name} did not start: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      const every = deps.superviseIntervalMs ?? 15_000;
      if (every > 0) {
        supervision = setInterval(() => {
          services.supervise().catch((error: unknown) => log(`supervision: ${error instanceof Error ? error.message : String(error)}`));
        }, every);
      }
      log(`daemon for network ${name} listening on ${info.url}`);
      return info;
    } catch (error) {
      await stop();
      throw error;
    }
  }

  async function stop(): Promise<void> {
    if (supervision !== null) clearInterval(supervision);
    supervision = null;
    collectors.abort();
    await Promise.all(servicesStopped.splice(0));
    for (const stream of streams) stream.end();
    streams.clear();
    if (server !== null) {
      const closing = server;
      server = null;
      closing.closeAllConnections();
      await new Promise<void>((resolveClose) => closing.close(() => resolveClose()));
    }
    if (network !== null) {
      await network.close();
      network = null;
    }
    if (daemonFile !== null) {
      await removeDaemonInfo(daemonFile);
      daemonFile = null;
    }
    if (guard !== null) {
      await guard.release();
      guard = null;
    }
    info = null;
  }

  let hosts = new Set<string>();
  let origins = new Set<string>();

  function sendJson(response: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body ?? null);
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    response.end(text);
  }

  function sendError(response: ServerResponse, error: unknown): void {
    const { status, body } = errorResponse(error);
    if (status >= 500) log(`request failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    if (response.headersSent) {
      response.end();
      return;
    }
    sendJson(response, status, body);
  }

  async function readBody(request: IncomingMessage, limit: number): Promise<unknown> {
    const declared = Number(request.headers["content-length"] ?? "0");
    if (declared > limit) throw new ApiError("invalid-request", `the request body is larger than ${limit} bytes`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const buffer = chunk as Buffer;
      size += buffer.length;
      if (size > limit) throw new ApiError("invalid-request", `the request body is larger than ${limit} bytes`);
      chunks.push(buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim() === "") return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new ApiError("invalid-request", `the request body is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (!hosts.has(request.headers.host ?? "")) throw new ApiError("forbidden-origin", `host ${request.headers.host ?? "(none)"} is not this daemon`);
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.has(origin)) throw new ApiError("forbidden-origin", `origin ${origin} may not use this daemon`);
      const url = new URL(request.url ?? "/", `http://${LISTEN_HOST}`);
      if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) {
        await serveStatic(webDist, request, response, url.pathname);
        return;
      }
      const caller = callerOf(request.headers.authorization);
      if (caller === null) throw new ApiError("unauthorized", "a valid session or agent token is required: Authorization: Bearer <token>");
      if (url.pathname === EVENTS_PATH && request.method === "GET") {
        await openStream(request, response);
        return;
      }
      if (url.pathname === coreRoutes.access.path && request.method === "GET") {
        sendJson(response, 200, caller);
        return;
      }
      const match = router.match(request.method ?? "GET", url.pathname);
      if (match === null) throw new ApiError("not-found", `no route ${request.method ?? "GET"} ${url.pathname}`);
      const { route, owner } = match.mounted;
      const access = routeAccess(route);
      if (!callerMay(caller, access)) throw new ApiError("forbidden", refusal(caller, access));
      // What agents change is on the record.
      if (caller.kind === "agent" && access !== "read") log(`agent ${caller.name}: ${route.method} ${url.pathname}`);
      let body: unknown = undefined;
      if (route.body !== undefined) {
        const parsed = route.body.safeParse(await readBody(request, bodyLimits[`${route.method} ${route.path}`] ?? maxBodyBytes));
        if (!parsed.success) {
          throw new ApiError(
            "invalid-request",
            "the request body is not valid",
            parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
          );
        }
        body = parsed.data;
      }
      const aborted = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) aborted.abort();
      });
      const context = contexts.get(owner);
      if (context === undefined) throw new ApiError("internal", `no context for ${owner ?? "the core"}`);
      const routeRequest: RouteRequest<Record<string, string>, unknown> = {
        params: match.params,
        body,
        query: Object.fromEntries(url.searchParams),
        signal: aborted.signal,
      };
      const result = await route.handle(routeRequest, context);
      sendJson(response, 200, result);
    } catch (error) {
      sendError(response, error);
    }
  }

  // The person's session, or the agent whose token a module's Credentials recognize. A module whose
  // check throws, or answers an access level that does not exist, lets nobody in.
  function callerOf(header: string | undefined): Caller | null {
    if (tokenMatches(header, token)) return { kind: "session" };
    const given = bearerOf(header);
    if (given === null) return null;
    for (const module of modules) {
      if (module.credentials === undefined) continue;
      let grant: { name: string; access: string } | null;
      try {
        grant = module.credentials.verify(given);
      } catch (error) {
        log(`[${module.name}] checking a token failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (grant === null) continue;
      const access = AGENT_ACCESS.find((level) => level === grant.access);
      if (access === undefined || grant.name === "") continue;
      return { kind: "agent", name: grant.name, access };
    }
    return null;
  }

  // Server-Sent Events: the current network snapshot and open plan first, then every event.
  async function openStream(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const services = network;
    if (services === null) throw new ApiError("internal", "the daemon is not running");
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write(": connected\n\n");
    const send = (topic: string, data: unknown): void => {
      if (!response.writableEnded) response.write(`event: ${topic}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    streams.add(response);
    const unsubscribe = bus.subscribe(send);
    const unwatch = services.watch(deps.pollIntervalMs ?? 5_000);
    const heartbeat = setInterval(() => {
      if (!response.writableEnded) response.write(": keep-alive\n\n");
    }, deps.heartbeatMs ?? 15_000);
    const close = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
      unwatch();
      streams.delete(response);
    };
    request.once("close", close);
    response.once("close", close);
    try {
      send(CORE_TOPICS.network, await services.snapshot());
    } catch (error) {
      log(`no first status for a new event stream: ${error instanceof Error ? error.message : String(error)}`);
    }
    const open = services.plans().find((plan: Plan) => !isFinal(plan));
    if (open !== undefined) send(CORE_TOPICS.plan, open);
  }

  return {
    start,
    stop,
    get info() {
      return info;
    },
    get network() {
      return network;
    },
    collectors: registry,
  };
}

// Why an agent may not call a route.
function refusal(caller: Caller, access: "read" | "change" | "session"): string {
  if (caller.kind === "session") return "refused";
  if (access === "session") return `only the person's own session may do this, not agent ${caller.name}`;
  return `agent ${caller.name} has read access, so it may only read. The person can connect it again with operate access to let it change things`;
}
