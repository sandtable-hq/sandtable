import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { z } from "zod";
import {
  NetworkSnapshotSchema,
  PlanSchema,
  handler,
  route,
  type ApiErrorBody,
  type CollectorStatus,
  type NetworkSnapshot,
  type Plan,
  type ServerModule,
} from "@sandtable/model";
import { GuardHeldError, networkPaths, readDaemonInfo, readSpec } from "@sandtable/store";
import { createDaemon, discoverServerModules, type Daemon, type DaemonDeps } from "../src/index.ts";
// TODO(testkit): use packages/testkit's fakes once they exist.
import { harness, type Harness } from "../../../packages/services/test/fakes.ts";

const TOKEN = "test-token-0123456789abcdefghijklmnop";
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface Running {
  h: Harness;
  daemon: Daemon;
  url: string;
  api(path: string, init?: RequestInit): Promise<Response>;
}

function depsFor(h: Harness, options: Partial<DaemonDeps>): DaemonDeps {
  return {
    root: h.dir,
    layout: h.ctx.layout,
    kinds: h.ctx.kinds,
    driver: h.ctx.driver,
    nodes: h.ctx.nodes,
    tokens: h.ctx.tokens,
    stack: async () => h.ctx.stack,
    upstreamDir: () => "/upstream",
    webDist: null,
    token: TOKEN,
    pollIntervalMs: 50,
    heartbeatMs: 1_000,
    network: { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 },
    log: () => undefined,
    ...options,
  };
}

async function start(options: Partial<DaemonDeps> = {}): Promise<Running> {
  const h = await harness();
  const daemon = createDaemon(depsFor(h, options));
  const info = await daemon.start();
  cleanups.push(async () => {
    await daemon.stop();
    await h.cleanup();
  });
  return {
    h,
    daemon,
    url: info.url,
    api: (path, init = {}) =>
      fetch(`${info.url}${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string> | undefined) } }),
  };
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function raw(url: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("the daemon listens on loopback, writes its owner-only daemon file, and guards the directory", async () => {
  const { h, daemon, url } = await start();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const paths = networkPaths(h.dir, "demo");
  const info = await readDaemonInfo(paths.daemon);
  assert.equal(info?.token, TOKEN);
  assert.equal(info?.url, url);
  assert.equal((await stat(paths.daemon)).mode & 0o777, 0o600);
  // daemon.json holds the session token: nothing under .sandtable/ is committed.
  assert.match(await readFile(join(h.dir, ".sandtable", ".gitignore"), "utf8"), /^\*$/m);

  const second = createDaemon(depsFor(h, {}));
  await assert.rejects(second.start(), GuardHeldError);

  await daemon.stop();
  assert.equal(await readDaemonInfo(paths.daemon), null);
  const again = createDaemon(depsFor(h, {}));
  await again.start();
  await again.stop();
});

test("the spec file can be named, and its network is the one served", async () => {
  const h = await harness();
  cleanups.push(() => h.cleanup());
  await writeFile(join(h.dir, "alt.json"), JSON.stringify({ apiVersion: "sandtable/v1", name: "alt", stack: "s", units: [{ id: "global", kind: "sv" }] }));
  const daemon = createDaemon(depsFor(h, { spec: join(h.dir, "alt.json") }));
  const info = await daemon.start();
  cleanups.push(() => daemon.stop());
  assert.equal(info.network, "alt");
  assert.equal((await readDaemonInfo(networkPaths(h.dir, "alt").daemon))?.port, info.port);
  const snapshot = (await (await fetch(`${info.url}/api/network`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()) as NetworkSnapshot;
  assert.deepEqual(
    snapshot.units.map((unit) => unit.id),
    ["global"],
  );
});

test("every API route needs the session token", async () => {
  const { url, api } = await start();
  const missing = await fetch(`${url}/api/network`);
  assert.equal(missing.status, 401);
  assert.equal((await json<ApiErrorBody>(missing)).error.code, "unauthorized");
  const wrong = await fetch(`${url}/api/network`, { headers: { Authorization: "Bearer not-the-token" } });
  assert.equal(wrong.status, 401);
  const events = await fetch(`${url}/api/events`);
  assert.equal(events.status, 401);
  const right = await api("/api/network");
  assert.equal(right.status, 200);
  const snapshot = await json<NetworkSnapshot>(right);
  assert.equal(snapshot.name, "demo");
  assert.deepEqual(
    snapshot.units.map((unit) => [unit.id, unit.status]),
    [
      ["global", "absent"],
      ["bank-a", "absent"],
      ["bank-b", "absent"],
    ],
  );
});

test("agents a module lets in are held to their access, and never reach routes for the session only", async () => {
  const seen: string[] = [];
  const agents: ServerModule = {
    name: "keys",
    credentials: {
      verify: (token) => {
        if (token === "reader-token") return { name: "reader", access: "read" };
        if (token === "operator-token") return { name: "operator", access: "operate" };
        if (token === "odd-token") return { name: "odd", access: "everything" as never };
        if (token === "throwing-token") throw new Error("store unreadable");
        return null;
      },
    },
    routes: [
      handler(route("GET", "/api/keys/list", "session"), undefined, async () => ({ keys: [] })),
      handler(route<Record<string, never>, { q: string }, { q: string }>("POST", "/api/keys/search", "read"), z.object({ q: z.string() }), async (r) => r.body),
      handler(route<Record<string, never>, { q: string }, { q: string }>("POST", "/api/keys/touch"), z.object({ q: z.string() }), async (r) => {
        seen.push(r.body.q);
        return r.body;
      }),
    ],
  };
  const logs: string[] = [];
  const { url, api } = await start({ modules: [agents], log: (message) => logs.push(message) });
  const as = (token: string, path: string, init: RequestInit = {}) =>
    fetch(`${url}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });

  // Who the token belongs to.
  assert.deepEqual(await json(await api("/api/access")), { kind: "session" });
  assert.deepEqual(await json(await as("reader-token", "/api/access")), { kind: "agent", name: "reader", access: "read" });
  assert.equal((await as("nobody", "/api/access")).status, 401);
  // A check that throws, or an access level that does not exist, lets nobody in.
  assert.equal((await as("throwing-token", "/api/network")).status, 401);
  assert.equal((await as("odd-token", "/api/network")).status, 401);
  assert.ok(logs.some((line) => line.includes("[keys] checking a token failed: store unreadable")));

  // Read access: GET routes and POSTs that only read.
  assert.equal((await as("reader-token", "/api/network")).status, 200);
  // The env's admin tokens act with every right on their participants: read agents get the public part.
  assert.equal((await as("reader-token", "/api/env")).status, 403);
  const shared = await json<{ units: Record<string, unknown>[] }>(await as("reader-token", "/api/env/public"));
  assert.ok(shared.units.every((unit) => !("adminToken" in unit)));
  assert.equal((await as("operator-token", "/api/env")).status, 200);
  assert.deepEqual(await json(await as("reader-token", "/api/keys/search", post({ q: "a" }))), { q: "a" });
  const refused = await as("reader-token", "/api/keys/touch", post({ q: "b" }));
  assert.equal(refused.status, 403);
  assert.equal((await json<ApiErrorBody>(refused)).error.code, "forbidden");
  assert.match((await json<ApiErrorBody>(await as("reader-token", "/api/plans/from-spec", { method: "POST" }))).error.message, /read access/);
  assert.deepEqual(seen, []);

  // Operate access changes things, on the record.
  assert.deepEqual(await json(await as("operator-token", "/api/keys/touch", post({ q: "c" }))), { q: "c" });
  assert.deepEqual(seen, ["c"]);
  assert.ok(logs.includes("agent operator: POST /api/keys/touch"));

  // Routes for the session only.
  for (const token of ["reader-token", "operator-token"]) {
    const response = await as(token, "/api/keys/list");
    assert.equal(response.status, 403);
    assert.match((await json<ApiErrorBody>(response)).error.message, /only the person's own session/);
  }
  assert.equal((await api("/api/keys/list")).status, 200);
  // The event stream is a read.
  const controller = new AbortController();
  const events = await as("reader-token", "/api/events", { signal: controller.signal });
  assert.equal(events.status, 200);
  controller.abort();
});

test("only the daemon's own origin and the dev origin are allowed, and the host must name the daemon", async () => {
  const { url } = await start({ devOrigin: "http://127.0.0.1:5173/" });
  const port = new URL(url).port;
  const auth = { Authorization: `Bearer ${TOKEN}` };
  assert.equal((await raw(url, "/api/network", { ...auth, Origin: "http://evil.example" })).status, 403);
  assert.equal(JSON.parse((await raw(url, "/api/network", { ...auth, Origin: "http://evil.example" })).body).error.code, "forbidden-origin");
  assert.equal((await raw(url, "/api/network", { ...auth, Origin: url })).status, 200);
  assert.equal((await raw(url, "/api/network", { ...auth, Origin: `http://localhost:${port}` })).status, 200);
  assert.equal((await raw(url, "/api/network", { ...auth, Origin: "http://127.0.0.1:5173" })).status, 200);
  // No Origin: same-origin GETs and the CLI. The token still guards the route.
  assert.equal((await raw(url, "/api/network", auth)).status, 200);
  // DNS rebinding: a foreign name that resolves to loopback.
  assert.equal((await raw(url, "/api/network", { ...auth, Host: `rebind.example:${port}` })).status, 403);
});

test("plans are made, approved, and run through the API", async () => {
  const { api } = await start();
  const made = await api("/api/plans/from-spec", { method: "POST" });
  assert.equal(made.status, 200);
  const plan = await json<Plan>(made);
  assert.equal(plan.title, "Create network demo");

  // Wait for the safe steps to run up to the approval.
  let current = plan;
  for (let i = 0; i < 200 && current.state !== "awaiting-approval"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    current = await json<Plan>(await api(`/api/plans/${plan.id}`));
  }
  assert.equal(current.state, "awaiting-approval");

  const invalid = await api(`/api/plans/${plan.id}/approve`, post({ steps: [] }));
  assert.equal(invalid.status, 400);
  const body = await json<ApiErrorBody>(invalid);
  assert.equal(body.error.code, "invalid-request");
  assert.ok(Array.isArray(body.error.details));

  const stale = await api(`/api/plans/${plan.id}/approve`, post({ specRevision: "0".repeat(64), steps: ["apply-2/restart"] }));
  assert.equal(stale.status, 409);
  assert.equal((await json<ApiErrorBody>(stale)).error.code, "stale-revision");

  const approved = await api(`/api/plans/${plan.id}/approve`, post({ specRevision: plan.specRevision, steps: ["apply-2/restart"] }));
  assert.equal(approved.status, 200);
  for (let i = 0; i < 200 && current.state !== "done"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    current = await json<Plan>(await api(`/api/plans/${plan.id}`));
  }
  assert.equal(current.state, "done");

  const plans = await json<Plan[]>(await api("/api/plans"));
  assert.equal(plans[0]?.id, plan.id);
  // What the daemon answers is what the model's run-time schema accepts, which the web shell checks.
  assert.deepEqual(PlanSchema.array().parse(plans), plans);
  assert.equal((await api("/api/plans/plan-none")).status, 404);
  assert.equal((await api("/api/nothing")).status, 404);
  const cancelDone = await api(`/api/plans/${plan.id}/cancel`, { method: "POST" });
  assert.equal(cancelDone.status, 400);

  const snapshot = await json<NetworkSnapshot>(await api("/api/network"));
  assert.ok(snapshot.units.every((unit) => unit.status === "running"));
  assert.deepEqual(NetworkSnapshotSchema.parse(snapshot), snapshot);
  const env = await json<{ units: { id: string }[] }>(await api("/api/env"));
  assert.equal(env.units.length, 3);
  const logs = await api("/api/units/bank-a/logs?tail=20");
  assert.equal(logs.status, 200);
  assert.equal((await api("/api/units/bank-a/logs?tail=lots")).status, 400);
});

test("changes are written into the spec and answered with a plan", async () => {
  const { h, api } = await start();
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const changed = await api("/api/network/changes", post({ baseRevision: read.revision, changes: [{ op: "add-validator", id: "issuer" }] }));
  assert.equal(changed.status, 200);
  assert.deepEqual((await json<Plan>(changed)).adds, ["global", "bank-a", "bank-b", "issuer"]);
  const invalidSpec = await api(
    "/api/network/changes",
    post({
      baseRevision: (await readSpec(h.ctx.project.spec).then((value) => (value.ok ? value.revision : ""))) as string,
      changes: [{ op: "add-validator", id: "sv" }],
    }),
  );
  assert.equal(invalidSpec.status, 422);
  assert.equal((await json<ApiErrorBody>(invalidSpec)).error.code, "invalid-spec");
  const notJson = await api("/api/network/changes", { method: "POST", body: "{" });
  assert.equal(notJson.status, 400);
});

async function readEvents(response: Response, until: (events: { event: string; data: unknown }[]) => boolean): Promise<{ event: string; data: unknown }[]> {
  const reader = response.body?.getReader();
  assert.ok(reader !== undefined);
  const decoder = new TextDecoder();
  let buffer = "";
  const events: { event: string; data: unknown }[] = [];
  const deadline = Date.now() + 5_000;
  while (!until(events) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event !== undefined && data !== undefined) events.push({ event, data: JSON.parse(data) });
    }
  }
  await reader.cancel();
  return events;
}

test("the event stream starts with the network snapshot and carries plan events", async () => {
  const { api } = await start();
  const response = await api("/api/events");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const making = api("/api/plans/from-spec", { method: "POST" });
  const events = await readEvents(response, (seen) => seen.some((item) => item.event === "plan"));
  assert.equal(events[0]?.event, "network");
  assert.equal((events[0]?.data as NetworkSnapshot | undefined)?.name, "demo");
  assert.ok(events.some((item) => item.event === "plan"));
  await making;
});

// Makes the network from the spec, approves every step that waits, and waits for the plan to finish.
async function bringUp(api: Running["api"]): Promise<Plan> {
  let current = await json<Plan>(await api("/api/plans/from-spec", { method: "POST" }));
  for (let i = 0; i < 400 && current.state !== "done" && current.state !== "failed"; i++) {
    const waiting = current.steps.filter((step) => step.state === "awaiting-approval").map((step) => step.id);
    if (current.state === "awaiting-approval" && waiting.length > 0)
      await api(`/api/plans/${current.id}/approve`, post({ specRevision: current.specRevision, steps: waiting }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    current = await json<Plan>(await api(`/api/plans/${current.id}`));
  }
  assert.equal(current.state, "done");
  return current;
}

test("tokens are minted for a user on a unit, for the session and agents with operate access only", async () => {
  const agents: ServerModule = {
    name: "keys",
    credentials: {
      verify: (token) =>
        token === "reader-token" ? { name: "reader", access: "read" } : token === "operator-token" ? { name: "operator", access: "operate" } : null,
    },
    routes: [],
  };
  const logs: string[] = [];
  const { url, api } = await start({ modules: [agents], log: (message) => logs.push(message) });
  const as = (token: string, body: unknown) =>
    fetch(`${url}/api/tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const early = await api("/api/tokens", post({ unit: "bank-a", user: "alice-app" }));
  assert.equal(early.status, 404);
  assert.match((await json<ApiErrorBody>(early)).error.message, /has not been created yet/);
  await bringUp(api);

  const minted = await api("/api/tokens", post({ unit: "bank-a", user: "alice-app" }));
  assert.equal(minted.status, 200);
  assert.deepEqual(await json(minted), { unit: "bank-a", user: "alice-app", audience: "https://canton.network.global", token: "token-for-alice-app" });
  assert.equal((await api("/api/tokens", post({ unit: "nowhere", user: "alice-app" }))).status, 404);
  const invalid = await api("/api/tokens", post({ unit: "bank-a", user: "Alice App" }));
  assert.equal(invalid.status, 400);
  assert.equal((await json<ApiErrorBody>(invalid)).error.code, "invalid-request");

  // It hands out the user's rights: an agent that may only read gets none.
  const refused = await as("reader-token", { unit: "bank-a", user: "alice-app" });
  assert.equal(refused.status, 403);
  assert.equal((await json<ApiErrorBody>(refused)).error.code, "forbidden");
  assert.equal((await as("operator-token", { unit: "bank-a", user: "alice-app" })).status, 200);
  assert.ok(logs.includes("agent operator: POST /api/tokens"));
});

test("the daemon keeps env.json, owner-only, and says on the env topic when it changes", async () => {
  const { h, api } = await start();
  const file = networkPaths(h.dir, "demo").env;
  await assert.rejects(stat(file), /ENOENT/, "nothing before the network exists");
  const response = await api("/api/events");
  const coming = readEvents(response, (seen) => seen.some((item) => item.event === "env"));
  await bringUp(api);
  const events = await coming;
  const published = events.find((item) => item.event === "env")?.data as { version: number; units: { id: string }[] } | undefined;
  assert.equal(published?.version, 1);
  for (let i = 0; i < 200; i++) {
    const text = await readFile(file, "utf8").catch(() => "");
    if (text !== "" && JSON.parse(text).units.length === 3) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), await json(await api("/api/env")));
});

test("feature modules are mounted under /api/<name>, with validated bodies, their own errors, and their own topics", async () => {
  const echo = route<{ id: string }, { text: string }, { id: string; text: string; network: string }>("POST", "/api/demo/echo/:id");
  const missing = route("GET", "/api/demo/missing");
  const publish = route("POST", "/api/demo/publish");
  class RouteError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "RouteError";
      this.code = code;
    }
  }
  let initialized = false;
  const module: ServerModule = {
    name: "demo",
    init: async () => {
      initialized = true;
    },
    routes: [
      handler(echo, z.strictObject({ text: z.string().min(1) }), async (request, ctx) => ({
        id: request.params.id,
        text: request.body.text,
        network: (await ctx.network.spec()).name,
      })),
      handler(missing, undefined, async () => {
        throw new RouteError("not-found", "nothing here");
      }),
      handler(publish, undefined, async (_request, ctx) => {
        ctx.events.publish("demo/hello", { hi: true });
        return { published: true };
      }),
    ],
  };
  const { api } = await start({ modules: [module] });
  assert.ok(initialized);
  const ok = await api("/api/demo/echo/x%20y", post({ text: "hello" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: "x y", text: "hello", network: "demo" });
  const bad = await api("/api/demo/echo/x", post({ text: "" }));
  assert.equal(bad.status, 400);
  assert.equal((await json<ApiErrorBody>(bad)).error.code, "invalid-request");
  const notFound = await api("/api/demo/missing");
  assert.equal(notFound.status, 404);
  assert.equal((await json<ApiErrorBody>(notFound)).error.message, "nothing here");

  const stream = await api("/api/events");
  const publishing = api("/api/demo/publish", { method: "POST" });
  const events = await readEvents(stream, (seen) => seen.some((item) => item.event === "demo/hello"));
  assert.deepEqual(events.find((item) => item.event === "demo/hello")?.data, { hi: true });
  await publishing;
});

test("collectors start with the daemon, follow the network, report into the shared collector service, and stop with it", async () => {
  const seen: NetworkSnapshot[] = [];
  let stopped = false;
  let readBy: CollectorStatus[] = [];
  const reporting: ServerModule = {
    name: "watcher",
    routes: [handler(route("GET", "/api/watcher/seen"), undefined, async (_request, ctx) => ctx.collectors.status())],
    collectors: [
      {
        name: "units",
        async start(ctx, signal, report) {
          const unsubscribe = ctx.network.subscribe((snapshot) => {
            seen.push(snapshot);
            report.statuses(
              snapshot.units.map((unit) => ({
                unit: unit.id,
                source: "updates",
                state: unit.status === "running" ? "live" : "idle",
                lastOffset: null,
                coverageStartOffset: null,
                recordTimes: {},
                error: null,
              })),
            );
          });
          signal.addEventListener("abort", () => {
            unsubscribe();
            stopped = true;
          });
        },
      },
    ],
  };
  const failing: ServerModule = {
    name: "broken",
    routes: [],
    collectors: [
      {
        name: "never",
        async start(ctx, _signal, report) {
          report.statuses([{ unit: "x", source: "traffic", state: "error", lastOffset: null, coverageStartOffset: null, recordTimes: {}, error: "boom" }]);
          readBy = ctx.collectors.status();
          throw new Error("no endpoint");
        },
      },
    ],
  };
  const logs: string[] = [];
  const { daemon, api } = await start({ modules: [failing, reporting], log: (message) => logs.push(message) });
  for (let i = 0; i < 200 && seen.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(seen[0]?.name, "demo", "the collector got the network without asking for it");
  assert.deepEqual(
    daemon.collectors.status().map((status) => [status.unit, status.state]),
    [
      ["global", "idle"],
      ["bank-a", "idle"],
      ["bank-b", "idle"],
    ],
  );
  // Another feature's routes read the same service. The collector that did not start is not in it.
  assert.equal((await json<CollectorStatus[]>(await api("/api/watcher/seen"))).length, 3);
  assert.equal(readBy.length, 1, "it had reported before it threw");
  assert.ok(logs.some((line) => /\[broken\] collector never did not start: no endpoint/.test(line)));

  // A plan's steps reach the collector as new snapshots.
  const plan = await json<Plan>(await api("/api/plans/from-spec", { method: "POST" }));
  for (let i = 0; i < 200 && !seen.some((snapshot) => snapshot.units.some((unit) => unit.status === "creating" || unit.instanceId !== null)); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(seen.length > 1, `plan ${plan.id} changed the network the collector follows`);
  await daemon.stop();
  assert.ok(stopped);
});

test("a module's services start once the daemon listens, and the daemon's stop waits for theirs", async () => {
  const events: string[] = [];
  const serving: ServerModule = {
    name: "listener",
    routes: [],
    services: [
      {
        name: "port",
        async start(ctx, signal) {
          events.push(`started for ${(await ctx.network.spec()).name}`);
          const stopped = new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => {
              setTimeout(() => {
                events.push("closed");
                resolve();
              }, 30);
            });
          });
          return { stopped };
        },
      },
      {
        name: "quiet",
        async start() {
          events.push("quiet started");
        },
      },
    ],
  };
  const failing: ServerModule = {
    name: "broken",
    routes: [],
    services: [
      {
        name: "never",
        async start() {
          throw new Error("port taken");
        },
      },
    ],
  };
  const logs: string[] = [];
  const { daemon } = await start({ modules: [failing, serving], log: (message) => logs.push(message) });
  assert.deepEqual(events, ["started for demo", "quiet started"]);
  assert.ok(logs.some((line) => /\[broken\] service never did not start: port taken/.test(line)));
  await daemon.stop();
  assert.deepEqual(events.at(-1), "closed", "the stop waited for the service to close");
});

test("a module that does not keep to its prefix, or clashes, stops the daemon from starting", async () => {
  const outside: ServerModule = { name: "demo", routes: [handler(route("GET", "/api/other/x"), undefined, async () => null)] };
  const h = await harness();
  cleanups.push(() => h.cleanup());
  await assert.rejects(createDaemon(depsFor(h, { modules: [outside] })).start(), /outside \/api\/demo/);
  const twice: ServerModule = { name: "demo", routes: [] };
  await assert.rejects(createDaemon(depsFor(h, { modules: [twice, twice] })).start(), /two modules/);
  const clash: ServerModule = { name: "plans", routes: [handler(route("GET", "/api/plans/:other"), undefined, async () => null)] };
  await assert.rejects(createDaemon(depsFor(h, { modules: [clash] })).start(), /clashes/);
  // The failed starts released the guard.
  const fine = createDaemon(depsFor(h, {}));
  await fine.start();
  await fine.stop();
});

test("the built web app is served without the token, with the app's routes falling back to index.html", async () => {
  const dist = await mkdtemp(join(tmpdir(), "st-dist-"));
  cleanups.push(() => rm(dist, { recursive: true, force: true }));
  await writeFile(join(dist, "index.html"), "<!doctype html><title>Sandtable</title>");
  await mkdir(join(dist, "assets"));
  await writeFile(join(dist, "assets", "app.js"), "console.log(1)");
  const { url } = await start({ webDist: dist });
  const index = await fetch(`${url}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await index.text(), /Sandtable/);
  const asset = await fetch(`${url}/assets/app.js`);
  assert.match(asset.headers.get("content-type") ?? "", /javascript/);
  assert.equal((await fetch(`${url}/network/bank-a`)).status, 200);
  assert.equal((await fetch(`${url}/assets/missing.js`)).status, 404);
  assert.equal((await raw(url, "/..%2f..%2fetc%2fpasswd", {})).status, 404);
  assert.equal((await raw(url, "/../../etc/passwd", {})).status, 200, "normalized by the URL parser to /etc/passwd, which is an app route");
});

test("without a built web app the daemon says how to build it", async () => {
  const { url } = await start({ webDist: join(tmpdir(), "no-such-dist") });
  const response = await fetch(`${url}/`);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /npm run build -w apps\/web/);
});

test("server modules are discovered from features/<name>/server/index.ts", async () => {
  const features = await mkdtemp(join(tmpdir(), "st-features-"));
  cleanups.push(() => rm(features, { recursive: true, force: true }));
  await mkdir(join(features, "alpha", "server"), { recursive: true });
  await writeFile(join(features, "alpha", "server", "index.ts"), 'export default { name: "alpha", routes: [] };\n');
  await mkdir(join(features, "beta", "web"), { recursive: true });
  const modules = await discoverServerModules(features);
  assert.deepEqual(
    modules.map((module) => module.name),
    ["alpha"],
  );
  await mkdir(join(features, "gamma", "server"), { recursive: true });
  await writeFile(join(features, "gamma", "server", "index.ts"), 'export default { name: "other", routes: [] };\n');
  await assert.rejects(discoverServerModules(features), /its folder is "gamma"/);
  assert.deepEqual(await discoverServerModules(join(features, "none")), []);
});

test("in the installed package, server modules are discovered from features/<name>/server/index.js", async () => {
  const root = await mkdtemp(join(tmpdir(), "st-features-js-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), '{ "type": "module" }\n');
  const features = join(root, "features");
  await mkdir(join(features, "alpha", "server"), { recursive: true });
  await writeFile(join(features, "alpha", "server", "index.js"), 'export default { name: "alpha", routes: [] };\n');
  // A source left next to it is not what the package runs.
  await mkdir(join(features, "beta", "server"), { recursive: true });
  await writeFile(join(features, "beta", "server", "index.ts"), 'export default { name: "beta", routes: [] };\n');
  assert.deepEqual(
    (await discoverServerModules(features, ".js")).map((module) => module.name),
    ["alpha"],
  );
  assert.deepEqual(
    (await discoverServerModules(features, ".ts")).map((module) => module.name),
    ["beta"],
  );
});
