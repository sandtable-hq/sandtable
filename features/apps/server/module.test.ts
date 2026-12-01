import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  RouteError,
  parseSpec,
  routeAccess,
  type Lock,
  type NetworkService,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkSpecInput,
  type RegisteredRoute,
  type ServerContext,
} from "@sandtable/model";
import { buildEnv, buildNetworkSnapshot, buildState } from "@sandtable/testkit";
import { appRoutes, APPS_TOPICS } from "../shared/routes.ts";
import type { AppList, ApproveAnswer, Review } from "../shared/types.ts";
import { appJsonOf } from "./app-json.ts";
import { AppsService } from "./apps.ts";
import { splitPackageName } from "./files.ts";
import type { Gateway, GatewaySource } from "./gateway.ts";
import { createAppsModule } from "./module.ts";
import { TRUST_FILE } from "./trust.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const SPEC: NetworkSpecInput = {
  apiVersion: "sandtable/v1",
  name: "demo",
  stack: "splice-0.10.3",
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator" },
  ],
  seed: {
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
    users: [
      { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }], primaryParty: "alice" },
      { id: "bob-app", on: "bank-b", rights: [{ actAs: "bob" }, { readAs: "bob" }] },
    ],
    dars: [{ path: "./dars/app.dar", on: ["bank-a", "bank-b"] }],
  },
  apps: [{ id: "hello", title: "Hello, Canton", ui: { dir: "ui" }, on: ["bank-a", "bank-b"], users: ["alice-app", "bob-app"] }],
  guide: "GUIDE.md",
};

function parsed(input: unknown): NetworkSpec {
  const result = parseSpec(input);
  assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.problems));
  return result.value;
}

async function fixtureDar(): Promise<string> {
  const dir = join(REPO, "fixtures", "splice-0.10.3", "dars");
  const name = (await readdir(dir)).filter((file) => file.endsWith(".dar")).sort()[0];
  assert.ok(name !== undefined);
  return join(dir, name);
}

interface World {
  dir: string;
  ctx: ServerContext;
  spec: NetworkSpec;
  lock: Lock | null;
  snapshot: NetworkSnapshot;
  published: { topic: string; data: unknown }[];
  logs: string[];
  deliver(snapshot: NetworkSnapshot): void;
}

async function world(input: NetworkSpecInput = SPEC): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), "st-apps-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "dars"));
  await mkdir(join(dir, "ui", "assets"), { recursive: true });
  await copyFile(await fixtureDar(), join(dir, "dars", "app.dar"));
  await writeFile(join(dir, "ui", "index.html"), "<!doctype html><title>Hello</title>");
  await writeFile(join(dir, "ui", "assets", "app.js"), "console.log(1);");
  await writeFile(join(dir, "GUIDE.md"), "# Hello\n");
  const spec = parsed(input);
  const listeners: ((snapshot: NetworkSnapshot) => void)[] = [];
  const state = buildState(spec);
  const w: World = {
    dir,
    spec,
    lock: null,
    snapshot: buildNetworkSnapshot({ spec, state }),
    published: [],
    logs: [],
    ctx: undefined as unknown as ServerContext,
    deliver(snapshot) {
      w.snapshot = snapshot;
      for (const listener of listeners) listener(snapshot);
    },
  };
  const network: NetworkService = {
    snapshot: async () => w.snapshot,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    spec: async () => w.spec,
    state: async () => state,
    lock: async () => w.lock,
    env: async () => buildEnv(w.snapshot, { parties: { "bank-a": { alice: "alice::1220aa" }, "bank-b": { bob: "bob::1220bb" } } }),
    token: async (request) => ({ ...request, audience: "test-audience", token: `token-${request.user}` }),
    change: () => Promise.reject(new Error("not used")),
  };
  const unused = new Proxy({}, { get: () => assert.fail("not used") }) as never;
  w.ctx = {
    paths: { specDir: dir, stateDir: join(dir, ".sandtable", "demo") },
    network,
    nodes: unused,
    collectors: unused,
    events: { publish: (topic, data) => w.published.push({ topic, data }) },
    log: (message) => w.logs.push(message),
  };
  return w;
}

function lockWith(apps: Record<string, number>): Lock {
  return {
    lockVersion: 1,
    sandtable: "0.0.0",
    stack: { id: "splice-0.10.3", manifest: "a".repeat(64) },
    images: {},
    portBlocks: { global: 0, "bank-a": 1, "bank-b": 2 },
    dars: {},
    apps: Object.fromEntries(Object.entries(apps).map(([id, port]) => [id, { port }])),
  };
}

// Gateways that only record what they were asked to do.
function fakeGateways(fail: Set<number> = new Set()) {
  const listening = new Map<number, GatewaySource>();
  const closed: number[] = [];
  return {
    listening,
    closed,
    factory: (port: number, source: GatewaySource): Gateway => ({
      port,
      async listen() {
        if (fail.has(port)) throw Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
        listening.set(port, source);
      },
      async close() {
        listening.delete(port);
        closed.push(port);
      },
    }),
  };
}

function routeOf(module: { routes: RegisteredRoute[] }, method: string, path: string): RegisteredRoute {
  const found = module.routes.find((item) => item.method === method && item.path === path);
  assert.ok(found, `${method} ${path}`);
  return found;
}

const request = (body: unknown = undefined) => ({ params: {}, body, query: {}, signal: new AbortController().signal });

test("the review says what the example brings: units, DARs with checksums and main packages, apps, parties, users, and the guide", async () => {
  const w = await world();
  const apps = new AppsService(w.ctx);
  await apps.load();
  const review = await apps.review();
  assert.deepEqual(
    review.units.map((unit) => `${unit.id}:${unit.kind}`),
    ["global:sv", "bank-a:validator", "bank-b:validator"],
  );
  const dar = review.dars[0];
  assert.equal(dar?.path, "./dars/app.dar");
  assert.equal(dar?.url, null);
  assert.equal(dar?.expectedSha256, null);
  assert.match(dar?.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.equal(dar?.bytes, (await stat(join(w.dir, "dars", "app.dar"))).size);
  assert.equal(dar?.mainPackage?.name, "splice-api-token-transfer-instruction-v1");
  assert.equal(dar?.mainPackage?.version, "1.0.0");
  assert.match(dar?.mainPackage?.id ?? "", /^[0-9a-f]{64}$/);
  assert.deepEqual(review.apps, [
    {
      id: "hello",
      title: "Hello, Canton",
      uiDir: "ui",
      archive: null,
      files: 2,
      bytes: 50,
      links: 0,
      on: ["bank-a", "bank-b"],
      users: ["alice-app", "bob-app"],
    },
  ]);
  assert.deepEqual(review.parties, [
    { alias: "alice", on: "bank-a" },
    { alias: "bob", on: "bank-b" },
  ]);
  assert.deepEqual(review.users[0], { id: "alice-app", on: "bank-a", rights: ["act as alice", "read as any party"], primaryParty: "alice" });
  assert.equal(review.guide?.path, "GUIDE.md");
  assert.equal(review.guide?.url, null);
  assert.deepEqual(review.problems, []);
  assert.equal(review.approval.state, "not-approved");
  assert.match(review.approval.fingerprint ?? "", /^[0-9a-f]{64}$/);
  assert.deepEqual(splitPackageName("splice-util-0.1.0"), { name: "splice-util", version: "0.1.0" });
  assert.deepEqual(splitPackageName("plain"), { name: "plain", version: null });
});

test("the fingerprint covers the spec, every DAR, every UI file, and the guide, and nothing else", async () => {
  const w = await world();
  const apps = new AppsService(w.ctx);
  await apps.load();
  const first = (await apps.review()).approval.fingerprint;
  const again = async (): Promise<string | null> => (await apps.review()).approval.fingerprint;
  await writeFile(join(w.dir, "notes.txt"), "not part of the example");
  assert.equal(await again(), first, "a file the spec does not name");
  await writeFile(join(w.dir, "ui", "assets", "app.js"), "console.log(2);");
  const afterUi = await again();
  assert.notEqual(afterUi, first, "a UI file");
  await writeFile(join(w.dir, "ui", "extra.css"), "p {}");
  const afterNewFile = await again();
  assert.notEqual(afterNewFile, afterUi, "a new UI file");
  await writeFile(join(w.dir, "dars", "app.dar"), Buffer.concat([Buffer.from("x"), Buffer.alloc(10)]));
  const afterDar = await apps.review();
  assert.equal(afterDar.approval.fingerprint, null, "a file that is not a DAR is a problem");
  assert.match(afterDar.problems[0]?.message ?? "", /is not a DAR/);
  await copyFile(await fixtureDar(), join(w.dir, "dars", "app.dar"));
  assert.equal(await again(), afterNewFile);
  await writeFile(join(w.dir, "GUIDE.md"), "# Hello again\n");
  assert.notEqual(await again(), afterNewFile, "the guide");
  const guideChanged = await again();
  w.spec = parsed({ ...SPEC, apps: [{ ...SPEC.apps?.[0], title: "Renamed" }] });
  assert.notEqual(await again(), guideChanged, "the spec");
});

test("files named by URL are read from their checked copies, show where they come from, and enter the fingerprint by URL", async () => {
  const w = await world();
  const darBytes = await readFile(await fixtureDar());
  const darSha = createHash("sha256").update(darBytes).digest("hex");
  const guideSha = "e".repeat(64);
  const archiveSha = "d".repeat(64);
  const darUrl = "https://example.com/app.dar";
  const byUrl = (overrides: Partial<NetworkSpecInput> = {}): NetworkSpec =>
    parsed({
      ...SPEC,
      seed: { ...SPEC.seed, dars: [{ url: darUrl, sha256: darSha, on: ["bank-a"] }] },
      apps: [{ ...SPEC.apps?.[0], ui: { archive: { url: "https://example.com/ui.zip", sha256: archiveSha } } }],
      guide: { url: "https://example.com/GUIDE.md", sha256: guideSha },
      ...overrides,
    });
  w.spec = byUrl();
  const apps = new AppsService(w.ctx);
  await apps.load();
  const missing = await apps.review();
  assert.deepEqual(
    missing.problems.map((problem) => problem.path),
    ["seed.dars.0.url", "apps.0.ui.archive", "guide.url"],
  );
  assert.match(missing.problems[0]?.message ?? "", /^https:\/\/example.com\/app.dar has not been downloaded yet: open the example with sandtable open/);

  const downloads = join(w.dir, ".sandtable", "_downloads");
  await mkdir(join(downloads, archiveSha), { recursive: true });
  await writeFile(join(downloads, `${darSha}.dar`), darBytes);
  await writeFile(join(downloads, archiveSha, "index.html"), "<!doctype html><title>Packed</title>");
  await writeFile(join(downloads, `${guideSha}.md`), "# Packed\n");
  const review = await apps.review();
  assert.deepEqual(review.problems, []);
  assert.equal(review.dars[0]?.path, darUrl);
  assert.equal(review.dars[0]?.url, darUrl);
  assert.equal(review.dars[0]?.expectedSha256, darSha);
  assert.equal(review.dars[0]?.sha256, darSha);
  assert.equal(review.dars[0]?.mainPackage?.name, "splice-api-token-transfer-instruction-v1");
  assert.deepEqual(review.apps[0]?.archive, { url: "https://example.com/ui.zip", sha256: archiveSha });
  assert.equal(review.apps[0]?.uiDir, `.sandtable/_downloads/${archiveSha}`);
  assert.equal(review.apps[0]?.files, 1);
  assert.deepEqual(review.guide && { path: review.guide.path, url: review.guide.url }, {
    path: "https://example.com/GUIDE.md",
    url: "https://example.com/GUIDE.md",
  });
  assert.match(review.approval.fingerprint ?? "", /^[0-9a-f]{64}$/);
  await apps.approve(review.approval.fingerprint ?? "");

  // A file of the unpacked archive that changes asks again, and is named as a file of the archive.
  await writeFile(join(downloads, archiveSha, "index.html"), "changed");
  const changed = await apps.review();
  assert.equal(changed.approval.state, "changed");
  assert.deepEqual(changed.approval.changed, ["UI file index.html of an archive"]);

  // A DAR by path whose bytes are not the sha256 its entry gives is a problem, and cannot be approved.
  w.spec = byUrl({ seed: { ...SPEC.seed, dars: [{ path: "./dars/app.dar", sha256: "f".repeat(64), on: ["bank-a"] }] } });
  const wrong = await apps.review();
  assert.deepEqual(
    wrong.problems.map((problem) => `${problem.path}: ${problem.message}`),
    [`seed.dars.0.sha256: ./dars/app.dar has sha256 ${darSha}, but the spec says ${"f".repeat(64)}`],
  );
  assert.equal(wrong.approval.fingerprint, null);
});

test("files the spec names that are missing are problems with their paths, and block approval", async () => {
  const w = await world();
  await rm(join(w.dir, "ui", "index.html"));
  await rm(join(w.dir, "GUIDE.md"));
  w.spec = parsed({ ...SPEC, seed: { ...SPEC.seed, dars: [{ path: "./dars/missing.dar", on: ["bank-a"] }] } });
  const module = createAppsModule();
  await module.init?.(w.ctx);
  const review = (await routeOf(module, "GET", "/api/apps/review").handle(request(), w.ctx)) as Review;
  assert.deepEqual(
    review.problems.map((problem) => `${problem.path}: ${problem.message}`),
    ["seed.dars.0.path: ./dars/missing.dar does not exist", "apps.0.ui.dir: ui has no index.html", "guide: GUIDE.md does not exist"],
  );
  assert.equal(review.approval.fingerprint, null);
  await assert.rejects(
    routeOf(module, "POST", "/api/apps/approve").handle(request({ fingerprint: "a".repeat(64) }), w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request" && Array.isArray(error.details),
  );
});

test("approving records the fingerprint owner-only; a changed example needs approval again and says what changed", async () => {
  const w = await world();
  const module = createAppsModule({ now: () => new Date("2026-12-01T10:00:00Z") });
  await module.init?.(w.ctx);
  const approve = routeOf(module, "POST", "/api/apps/approve");
  const review = (await routeOf(module, "GET", "/api/apps/review").handle(request(), w.ctx)) as Review;
  const fingerprint = review.approval.fingerprint ?? "";
  await assert.rejects(
    approve.handle(request({ fingerprint: "b".repeat(64) }), w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "stale-revision",
  );
  const answer = (await approve.handle(request({ fingerprint }), w.ctx)) as ApproveAnswer;
  assert.equal(answer.approval.state, "approved");
  assert.equal(answer.approval.approvedAt, "2026-12-01T10:00:00.000Z");
  const file = join(w.dir, ".sandtable", "demo", TRUST_FILE);
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  await writeFile(join(w.dir, "ui", "assets", "app.js"), "console.log('changed');");
  const list = (await routeOf(module, "GET", "/api/apps").handle(request(), w.ctx)) as AppList;
  assert.equal(list.approval.state, "changed");
  assert.deepEqual(list.approval.changed, ["UI file ui/assets/app.js"]);
  assert.equal(list.approval.approvedFingerprint, fingerprint);

  // Another daemon reads the same approval.
  const later = new AppsService(w.ctx);
  await later.load();
  assert.equal((await later.review()).approval.approvedAt, "2026-12-01T10:00:00.000Z");

  // A broken approval file approves nothing and is not overwritten.
  await writeFile(file, "{ broken");
  const broken = new AppsService(w.ctx);
  await broken.load();
  const state = (await broken.review()).approval;
  assert.equal(state.state, "unknown");
  assert.match(state.problem ?? "", /is not JSON/);
  await assert.rejects(broken.approve(state.fingerprint ?? ""), /is not JSON/);
});

test("only the person's session may approve; anyone who may read sees the apps and the review", () => {
  const module = createAppsModule();
  assert.equal(routeAccess(routeOf(module, "POST", "/api/apps/approve")), "session");
  assert.equal(routeAccess(routeOf(module, "GET", "/api/apps")), "read");
  assert.equal(routeAccess(routeOf(module, "GET", "/api/apps/review")), "read");
  assert.equal(routeAccess(appRoutes.approve), "session");
});

test("gateways follow the network: no port, waiting for units, listening, refused until approved, and closed when the app goes", async () => {
  const w = await world();
  const gateways = fakeGateways();
  const apps = new AppsService(w.ctx, { gateway: gateways.factory, reconcileMs: 60_000 });
  await apps.load();
  const stop = new AbortController();
  // Nothing exists yet: no unit is created, and the lock gives no port.
  const empty = buildState(w.spec);
  w.snapshot = buildNetworkSnapshot({ spec: w.spec, state: { ...empty, units: {} } });
  const { stopped } = await apps.start(stop.signal);
  let list = await apps.list();
  assert.equal(list.apps[0]?.status, "no-port");
  assert.equal(list.apps[0]?.url, null);

  w.lock = lockWith({ hello: 20300 });
  await apps.reconcile();
  list = await apps.list();
  assert.equal(list.apps[0]?.status, "waiting");
  assert.match(list.apps[0]?.detail ?? "", /Waiting for bank-a, bank-b to be created/);
  assert.equal(gateways.listening.size, 0);

  w.deliver(buildNetworkSnapshot({ spec: w.spec, state: empty }));
  await apps.reconcile();
  list = await apps.list();
  assert.equal(list.apps[0]?.status, "not-approved");
  assert.equal(list.apps[0]?.url, "http://127.0.0.1:20300/");
  const source = gateways.listening.get(20300);
  assert.ok(source !== undefined);
  assert.equal(await source.approved(), false);
  assert.deepEqual(source.ledger("bank-a"), { base: "http://127.0.0.1:20175" });
  assert.equal(await source.token("bank-a", "alice-app"), "token-alice-app");

  await apps.approve(list.approval.fingerprint ?? "");
  list = await apps.list();
  assert.equal(list.apps[0]?.status, "serving");
  assert.equal(await source.approved(), true);
  assert.match(source.approvedFile("assets/app.js") ?? "", /^[0-9a-f]{64}$/);
  assert.ok(w.published.some((event) => event.topic === APPS_TOPICS.apps && (event.data as AppList).apps[0]?.status === "serving"));

  // A parked unit: the gateway keeps serving and says where calls fail.
  const parked = buildNetworkSnapshot({ spec: w.spec, state: empty });
  w.deliver({ ...parked, units: parked.units.map((unit) => (unit.id === "bank-b" ? { ...unit, intent: "stopped", status: "stopped" } : unit)) });
  await apps.reconcile();
  list = await apps.list();
  assert.equal(list.apps[0]?.status, "serving");
  assert.match(list.apps[0]?.detail ?? "", /bank-b is stopped/);
  assert.deepEqual(source.ledger("bank-b"), { problem: "bank-b is parked. Bring it back from Sandtable's Network screen" });

  // The app leaves the spec: its gateway closes.
  w.spec = parsed({ ...SPEC, apps: [] });
  await apps.reconcile();
  assert.deepEqual(gateways.closed, [20300]);
  stop.abort();
  await stopped;
});

test("a gateway that cannot listen says so, and tries again", async () => {
  const w = await world();
  w.lock = lockWith({ hello: 20300 });
  const busy = new Set([20300]);
  const gateways = fakeGateways(busy);
  const apps = new AppsService(w.ctx, { gateway: gateways.factory, reconcileMs: 60_000 });
  await apps.load();
  const stop = new AbortController();
  const { stopped } = await apps.start(stop.signal);
  const list = await apps.list();
  assert.equal(list.apps[0]?.status, "failed");
  assert.match(list.apps[0]?.detail ?? "", /Port 20300 cannot be used: another program listens on it/);
  busy.clear();
  await apps.reconcile();
  assert.equal((await apps.list()).apps[0]?.status, "not-approved");
  stop.abort();
  await stopped;
  assert.deepEqual(gateways.closed, [20300], "stopping closes every gateway");
});

test("app.json: the app's units with their parties, and one entry per user per unit that seeds it, with rights as aliases", async () => {
  const w = await world();
  const env = await w.ctx.network.env();
  const app = w.spec.apps?.[0];
  assert.ok(app !== undefined);
  const json = appJsonOf(w.spec, app, env);
  assert.deepEqual(json, {
    version: 1,
    app: { id: "hello", title: "Hello, Canton" },
    network: "demo",
    units: [
      { id: "bank-a", parties: { alice: "alice::1220aa" } },
      { id: "bank-b", parties: { bob: "bob::1220bb" } },
    ],
    users: [
      { id: "alice-app", unit: "bank-a", primaryParty: "alice", actAs: ["alice"], readAs: [] },
      { id: "bob-app", unit: "bank-b", primaryParty: null, actAs: ["bob"], readAs: ["bob"] },
    ],
  });
  assert.ok(!JSON.stringify(json).includes("token"), "no secret in it");
  // A title defaults to the id.
  assert.equal(appJsonOf(w.spec, { ...app, title: undefined } as typeof app, env).app.title, "hello");
});
