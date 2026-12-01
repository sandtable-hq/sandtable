import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  RouteError,
  parseSpec,
  routeAccess,
  type CollectorService,
  type CollectorStatus,
  type NetworkService,
  type NetworkSpec,
  type RegisteredRoute,
  type ServerContext,
  type UpdateHeader,
} from "@sandtable/model";
import { appRoutes, APPS_TOPICS } from "../shared/routes.ts";
import type { GuideAnswer } from "../shared/types.ts";
import { changesSince, CHANGE_LIMIT, GuideError, GuideService, markNow, readGuide, type GuideApps } from "./guide.ts";
import { MARKS_FILE } from "./marks.ts";
import { createAppsModule } from "./module.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const GUIDE = `# Hello

Intro.

## Before you start

Open it.

## 1. Issue a token

[The transaction](sandtable:/ledger/units/bank-a/updates/latest?since=step)
`;

function spec(guide: string | undefined): NetworkSpec {
  const result = parseSpec({
    apiVersion: "sandtable/v1",
    name: "demo",
    stack: "splice-0.10.3",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
      { id: "bank-b", kind: "validator" },
    ],
    seed: { parties: [{ alias: "alice", on: "bank-a" }], users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }], dars: [] },
    apps: [{ id: "hello", ui: { dir: "ui" }, on: ["bank-a"], users: ["alice-app"] }],
    ...(guide === undefined ? {} : { guide }),
  });
  assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.problems));
  return result.value;
}

function header(unit: string, offset: number): UpdateHeader {
  return {
    unit,
    offset,
    updateId: `1220${unit}${offset}`,
    kind: "transaction",
    synchronizerId: "global-domain::1220",
    recordTime: "2026-12-01T10:00:00Z",
    commandId: null,
    workflowId: null,
    templates: [],
    witnesses: [],
    paidTrafficCost: null,
  };
}

// Collectors that hold the headers given, and report each unit's last offset.
function collectors(world: { headers: UpdateHeader[]; statuses: CollectorStatus[] }): CollectorService {
  return {
    status: () => world.statuses,
    headers: (query) =>
      world.headers
        .filter((item) => item.unit === query.unit)
        .sort((a, b) => b.offset - a.offset)
        .slice(0, query.limit),
  };
}

function status(unit: string, lastOffset: number | null, fields: Partial<CollectorStatus> = {}): CollectorStatus {
  return { unit, source: "updates", state: "live", lastOffset, coverageStartOffset: 1, recordTimes: {}, error: null, ...fields };
}

interface World {
  dir: string;
  ctx: ServerContext;
  spec: NetworkSpec;
  ledger: { headers: UpdateHeader[]; statuses: CollectorStatus[] };
  published: { topic: string; data: unknown }[];
  apps: GuideApps;
}

async function world(guide: string | null = "GUIDE.md", text: string = GUIDE): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), "st-guide-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "GUIDE.md"), text);
  const ledger = { headers: [header("bank-a", 3), header("bank-a", 4)], statuses: [status("bank-a", 4), status("bank-b", 2), status("global", null)] };
  const w: World = {
    dir,
    spec: spec(guide ?? undefined),
    ledger,
    published: [],
    apps: { facts: async () => ({ apps: { hello: "http://127.0.0.1:26300/" }, approval: "approved" }) },
    ctx: undefined as unknown as ServerContext,
  };
  const network = { spec: async () => w.spec } as unknown as NetworkService;
  w.ctx = {
    paths: { specDir: dir, stateDir: join(dir, ".sandtable", "demo") },
    network,
    nodes: new Proxy({}, { get: () => assert.fail("not used") }) as never,
    collectors: collectors(ledger),
    events: { publish: (topic, data) => w.published.push({ topic, data }) },
    log: () => undefined,
  };
  return w;
}

async function service(w: World): Promise<GuideService> {
  const guide = new GuideService(w.ctx, w.apps, { now: () => new Date("2026-12-01T10:00:00.000Z"), pollMs: 10 });
  await guide.load();
  return guide;
}

test("the guide: its text, its steps by heading anchor, the apps' addresses, and no marks yet", async () => {
  const w = await world();
  const answer = await (await service(w)).answer();
  assert.equal(answer.path, "GUIDE.md");
  assert.equal(answer.source, GUIDE);
  assert.equal(answer.problem, null);
  assert.deepEqual(answer.steps, [
    { id: "before-you-start", title: "Before you start" },
    { id: "1-issue-a-token", title: "1. Issue a token" },
  ]);
  assert.equal(answer.current, null);
  assert.deepEqual(answer.marks, {});
  assert.deepEqual(answer.apps, { hello: "http://127.0.0.1:26300/" });
  assert.equal(answer.approval, "approved");
  assert.equal(answer.marksProblem, null);
});

test("a spec without a guide has none, and a step cannot be started", async () => {
  const w = await world(null);
  const guide = await service(w);
  const answer = await guide.answer();
  assert.equal(answer.path, null);
  assert.equal(answer.source, null);
  await assert.rejects(guide.start("anything"), (error: unknown) => error instanceof GuideError && error.kind === "no-guide");
});

test("starting a step records each unit's offset, makes it current, persists, and publishes", async () => {
  const w = await world();
  const guide = await service(w);
  const answer = await guide.start("1-issue-a-token");
  assert.equal(answer.current, "1-issue-a-token");
  // global's collector had read nothing yet, so it has no mark.
  assert.deepEqual(answer.marks["1-issue-a-token"], { at: "2026-12-01T10:00:00.000Z", offsets: { "bank-a": 4, "bank-b": 2 } });
  assert.deepEqual(answer.changes["1-issue-a-token"], [
    { unit: "bank-a", after: 4, updates: 0, atLeast: false, lag: null },
    { unit: "bank-b", after: 2, updates: 0, atLeast: false, lag: null },
  ]);
  assert.equal((await stat(join(w.dir, ".sandtable", "demo", MARKS_FILE))).mode & 0o777, 0o600);
  assert.deepEqual(w.published.at(-1), { topic: APPS_TOPICS.guide, data: answer });

  // New updates arrive; the next answer counts them.
  w.ledger.headers.push(header("bank-a", 5), header("bank-a", 6), header("bank-b", 3));
  w.ledger.statuses[1] = status("bank-b", 3, { state: "catching-up" });
  const later = await guide.answer();
  assert.deepEqual(later.changes["1-issue-a-token"], [
    { unit: "bank-a", after: 4, updates: 2, atLeast: false, lag: null },
    { unit: "bank-b", after: 2, updates: 1, atLeast: false, lag: "catching-up" },
  ]);

  // A daemon that starts again reads the marks back.
  const again = await (await service(w)).answer();
  assert.equal(again.current, "1-issue-a-token");
  assert.deepEqual(again.marks, later.marks);
});

test("a step the guide does not have cannot be started; marks of steps the guide lost are not shown", async () => {
  const w = await world();
  const guide = await service(w);
  await guide.start("before-you-start");
  await assert.rejects(guide.start("9-nope"), (error: unknown) => error instanceof GuideError && error.kind === "no-step");
  await writeFile(join(w.dir, "GUIDE.md"), "# Hello\n\n## A different step\n");
  const answer = await guide.answer();
  assert.deepEqual(answer.marks, {});
  assert.equal(answer.current, null);
});

test("what changed: unknown without a collector, at least when the index starts after the mark or the count is cut", () => {
  const ledger = {
    headers: Array.from({ length: CHANGE_LIMIT + 5 }, (_, index) => header("bank-a", index + 1)),
    statuses: [status("bank-a", CHANGE_LIMIT + 5), status("bank-b", 40, { coverageStartOffset: 30 })],
  };
  assert.deepEqual(changesSince({ at: "x", offsets: { "bank-a": 0, "bank-b": 10, gone: 3 } }, collectors(ledger)), [
    { unit: "bank-a", after: 0, updates: CHANGE_LIMIT, atLeast: true, lag: null },
    { unit: "bank-b", after: 10, updates: 0, atLeast: true, lag: null },
    { unit: "gone", after: 3, updates: 0, atLeast: false, lag: "unknown" },
  ]);
  assert.deepEqual(markNow(collectors(ledger), new Date("2026-12-01T00:00:00Z")).offsets, { "bank-a": CHANGE_LIMIT + 5, "bank-b": 40 });
});

test("the guide is read as a regular file inside the spec's folder, as UTF-8 text, and never through a link", async () => {
  const w = await world();
  await writeFile(join(w.dir, "..", `outside-${process.pid}.md`), "# Outside");
  cleanups.push(() => rm(join(w.dir, "..", `outside-${process.pid}.md`), { force: true }));
  await symlink(join(w.dir, "..", `outside-${process.pid}.md`), join(w.dir, "LINK.md"));
  await mkdir(join(w.dir, "folder.md"));
  await writeFile(join(w.dir, "BIG.md"), "x".repeat(600 * 1024));
  await writeFile(join(w.dir, "LATIN1.md"), Buffer.from([0x23, 0x20, 0xe9]));
  await writeFile(join(w.dir, "BOM.md"), "﻿# Title");
  assert.deepEqual(await readGuide(w.dir, "GUIDE.md"), { source: GUIDE });
  assert.deepEqual(await readGuide(w.dir, "BOM.md"), { source: "# Title" });
  assert.match((await readGuide(w.dir, "LINK.md").then((read) => ("problem" in read ? read.problem : ""))) ?? "", /symbolic link/);
  assert.match((await readGuide(w.dir, "MISSING.md").then((read) => ("problem" in read ? read.problem : ""))) ?? "", /does not exist/);
  assert.match((await readGuide(w.dir, "folder.md").then((read) => ("problem" in read ? read.problem : ""))) ?? "", /not a regular file/);
  assert.match((await readGuide(w.dir, "BIG.md").then((read) => ("problem" in read ? read.problem : ""))) ?? "", /larger than 512 KiB/);
  assert.match((await readGuide(w.dir, "LATIN1.md").then((read) => ("problem" in read ? read.problem : ""))) ?? "", /not UTF-8/);

  w.spec = spec("LINK.md");
  const answer = await (await service(w)).answer();
  assert.equal(answer.source, null);
  assert.match(answer.problem ?? "", /symbolic link/);
});

test("the service publishes the guide when it changes, and stops when asked", async () => {
  const w = await world();
  const guide = await service(w);
  const controller = new AbortController();
  const { stopped } = await guide.follow(controller.signal);
  const guides = () => w.published.filter((item) => item.topic === APPS_TOPICS.guide);
  assert.equal(guides().length, 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(guides().length, 1, "an unchanged guide is not published again");
  await writeFile(join(w.dir, "GUIDE.md"), `${GUIDE}\n## 2. One more\n`);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(guides().length, 2);
  const last = guides().at(-1);
  assert.ok(last !== undefined);
  assert.equal((last.data as GuideAnswer).steps.length, 3);
  controller.abort();
  await stopped;
});

// ---------------------------------------------------------------------------------------------
// Routes

function routeOf(routes: RegisteredRoute[], method: string, path: string): RegisteredRoute {
  const found = routes.find((item) => item.method === method && item.path === path);
  assert.ok(found, `${method} ${path}`);
  return found;
}

test("reading the guide and the calls is read; starting a step is a change", () => {
  const module = createAppsModule();
  assert.equal(routeAccess(routeOf(module.routes, "GET", appRoutes.guide.path)), "read");
  assert.equal(routeAccess(routeOf(module.routes, "GET", appRoutes.calls.path)), "read");
  assert.equal(routeAccess(routeOf(module.routes, "POST", appRoutes.startStep.path)), "change");
  assert.equal(appRoutes.startStep.path, "/api/apps/guide/steps/:step/start");
});

test("the routes answer the guide, start steps with the errors of the API, and list calls", async () => {
  const w = await world();
  // The module's own apps service reads the example: it needs the spec's UI folder and a lock.
  await mkdir(join(w.dir, "ui"));
  await writeFile(join(w.dir, "ui", "index.html"), "<!doctype html>");
  const network = w.ctx.network as unknown as Record<string, unknown>;
  network["lock"] = async () => null;
  const module = createAppsModule();
  await module.init?.(w.ctx);
  const request = (params: Record<string, string> = {}, query: Record<string, string> = {}) => ({
    params,
    body: undefined,
    query,
    signal: new AbortController().signal,
  });
  const answer = (await routeOf(module.routes, "GET", appRoutes.guide.path).handle(request(), w.ctx)) as GuideAnswer;
  assert.equal(answer.steps.length, 2);
  assert.equal(answer.approval, "not-approved");
  assert.deepEqual(answer.apps, { hello: null });

  const start = routeOf(module.routes, "POST", appRoutes.startStep.path);
  const started = (await start.handle(request({ step: "before-you-start" }), w.ctx)) as GuideAnswer;
  assert.equal(started.current, "before-you-start");
  await assert.rejects(start.handle(request({ step: "nope" }), w.ctx), (error: unknown) => error instanceof RouteError && error.code === "not-found");

  const calls = routeOf(module.routes, "GET", appRoutes.calls.path);
  assert.deepEqual(await calls.handle(request(), w.ctx), { calls: [] });
  assert.deepEqual(await calls.handle(request({}, { app: "hello" }), w.ctx), { calls: [] });
});
