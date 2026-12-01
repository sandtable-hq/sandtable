import assert from "node:assert/strict";
import { after, test } from "node:test";
import { parseSpec, type NetworkSpec, type UnitState } from "@sandtable/model";
import type { CallOptions, DiscoveredContainer, DiscoveredProject, RuntimeDriver, StepDef } from "@sandtable/model";
import {
  EventBus,
  ServiceError,
  applyChanges,
  appPorts,
  assignBlocks,
  withAppPorts,
  ownershipProblems,
  restoreRemoved,
  boundDriver,
  makePlan,
  parseLogLine,
  restartStepIndex,
  statusWithoutProbe,
  type Activity,
} from "../src/index.ts";
import { SPEC, harness, type Harness } from "./fakes.ts";

const open: Harness[] = [];
after(async () => {
  for (const item of open) await item.cleanup();
});

function spec(input: unknown): NetworkSpec {
  const parsed = parseSpec(input);
  assert.ok(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.problems));
  return parsed.value;
}

const code = (expected: string) => (error: unknown) => error instanceof ServiceError && error.code === expected;

test("changes are written into the spec as written, and run intents are kept apart", () => {
  const raw = {
    ...SPEC,
    seed: {
      parties: [{ alias: "alice", on: "bank-b" }],
      users: [{ id: "app", on: "bank-b", rights: [{ actAs: "alice" }] }],
      dars: [{ path: "./a.dar", on: ["bank-a", "bank-b"] }],
    },
  };
  const added = applyChanges(raw, [
    { op: "add-validator", id: "issuer" },
    { op: "set-intent", id: "bank-a", intent: "stopped" },
  ]);
  assert.deepEqual((added.raw["units"] as unknown[]).at(-1), { id: "issuer", kind: "validator" });
  assert.deepEqual(added.intents, { "bank-a": "stopped" });
  assert.equal("runtime" in added.raw, false, "defaults left out stay out");
  assert.equal((raw.units as unknown[]).length, 3, "the input is not changed");

  // Removing a validator takes its seed entries with it.
  const removed = applyChanges(raw, [{ op: "remove-unit", id: "bank-b" }]);
  assert.deepEqual(removed.raw["seed"], { parties: [], users: [], dars: [{ path: "./a.dar", on: ["bank-a"] }] });

  assert.throws(() => applyChanges(raw, [{ op: "add-validator", id: "bank-a" }]), code("invalid-request"));
  assert.throws(() => applyChanges(raw, [{ op: "remove-unit", id: "global" }]), code("invalid-request"));
  assert.throws(() => applyChanges(raw, [{ op: "remove-unit", id: "nobody" }]), code("invalid-request"));
  assert.throws(() => applyChanges(raw, [{ op: "set-intent", id: "nobody", intent: "running" }]), code("invalid-request"));
  assert.throws(() => applyChanges(raw, [{ op: "adopt-party", party: { alias: "alice", on: "bank-a" } }]), code("invalid-request"));

  const merged = applyChanges(raw, [{ op: "adopt-dar", dar: { path: "./a.dar", on: ["bank-b", "issuer"] } }]);
  assert.deepEqual((merged.raw["seed"] as { dars: unknown[] }).dars, [{ path: "./a.dar", on: ["bank-a", "bank-b", "issuer"] }]);

  const adopted = applyChanges(SPEC, [
    { op: "adopt-party", party: { alias: "bob", on: "bank-a" } },
    { op: "adopt-user", user: { id: "bob-app", on: "bank-a", rights: [{ actAs: "bob" }] } },
    { op: "adopt-dar", dar: { path: "./b.dar", on: ["bank-a"] } },
  ]);
  assert.deepEqual(adopted.raw["seed"], {
    parties: [{ alias: "bob", on: "bank-a" }],
    users: [{ id: "bob-app", on: "bank-a", rights: [{ actAs: "bob" }] }],
    dars: [{ path: "./b.dar", on: ["bank-a"] }],
  });
});

test("adopt-user merges into the seed's entry for the same user and unit, instead of failing or adding a second", () => {
  const raw = {
    ...SPEC,
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "carol", on: "bank-a" },
      ],
      users: [
        { id: "app", on: "bank-a", rights: [{ actAs: "alice" }] },
        { id: "app", on: "bank-b", rights: [] },
      ],
    },
  };
  const merged = applyChanges(raw, [
    {
      op: "adopt-user",
      user: { id: "app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }, { readAsAnyParty: true }], primaryParty: "carol" },
    },
  ]);
  assert.deepEqual((merged.raw["seed"] as { users: unknown[] }).users, [
    { id: "app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }], primaryParty: "carol" },
    { id: "app", on: "bank-b", rights: [] },
  ]);
  // A change without a primary party keeps the entry's.
  const again = applyChanges(merged.raw, [{ op: "adopt-user", user: { id: "app", on: "bank-a", rights: [{ actAs: "carol" }] } }]);
  assert.deepEqual((again.raw["seed"] as { users: unknown[] }).users[0], {
    id: "app",
    on: "bank-a",
    rights: [{ actAs: "alice" }, { readAsAnyParty: true }, { actAs: "carol" }],
    primaryParty: "carol",
  });
  // Another unit is another entry.
  const elsewhere = applyChanges(raw, [{ op: "adopt-user", user: { id: "app", on: "issuer", rights: [] } }]);
  assert.equal((elsewhere.raw["seed"] as { users: unknown[] }).users.length, 3);
});

const unit = (block: number): UnitState => ({ instanceId: `u-${block}`, kind: "validator", intent: "running", block, parties: {}, seed: {} });

test("port blocks: 0 for the sv unit, the lock's block when free, otherwise the lowest free one", () => {
  const network = spec({ ...SPEC, units: [...SPEC.units, { id: "issuer", kind: "validator" }] });
  assert.deepEqual(assignBlocks(network, {}, null, ["bank-a", "global", "bank-b"]), { global: 0, "bank-a": 1, "bank-b": 2 });
  const lock = {
    lockVersion: 1 as const,
    sandtable: "0",
    stack: { id: "s", manifest: "a".repeat(64) },
    images: {},
    dars: {},
    portBlocks: { "bank-b": 1, issuer: 7 },
  };
  // bank-b keeps its block from the lock, and bank-a does not take it.
  assert.deepEqual(assignBlocks(network, { global: { ...unit(0), kind: "sv" } }, lock, ["bank-a", "bank-b"]), { "bank-a": 2, "bank-b": 1 });
  // A lock block that a unit in state already uses is not reused, and block 1 stays kept for bank-b.
  assert.deepEqual(assignBlocks(network, { "bank-a": unit(7) }, lock, ["issuer"]), { issuer: 2 });
});

test("app ports: one block of their own after the units', kept from the lock, and never given to a unit", () => {
  const seed = {
    parties: [{ alias: "alice", on: "bank-a" }],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
  };
  const app = (id: string) => ({ id, ui: { dir: "ui" }, on: ["bank-a"], users: ["alice-app"] });
  const network = spec({ ...SPEC, seed, apps: [app("hello"), app("vaults")] });
  // Three units: blocks 0 to 2. The apps take block 3.
  assert.deepEqual(appPorts(network, {}, null), { ports: { hello: 20300, vaults: 20301 }, problems: [] });
  const lock = {
    lockVersion: 1 as const,
    sandtable: "0",
    stack: { id: "s", manifest: "a".repeat(64) },
    images: {},
    dars: {},
    portBlocks: { global: 0, "bank-a": 1, "bank-b": 2 },
    apps: { vaults: { port: 20300 } },
  };
  // vaults keeps its port, and hello takes the next one.
  assert.deepEqual(appPorts(network, {}, lock).ports, { hello: 20301, vaults: 20300 });
  // A new unit skips the apps' block.
  const more = spec({ ...SPEC, seed, units: [...SPEC.units, { id: "issuer", kind: "validator" }], apps: [app("hello")] });
  assert.deepEqual(assignBlocks(more, { global: { ...unit(0), kind: "sv" }, "bank-a": unit(1), "bank-b": unit(2) }, lock, ["issuer"]), { issuer: 4 });
  // A unit already in the lock's apps block moves the apps to a free block.
  assert.deepEqual(appPorts(network, { "bank-a": unit(3) }, lock).ports, { hello: 20400, vaults: 20401 });
  // Without apps, the lock loses its apps field.
  assert.equal("apps" in withAppPorts(lock, {}), false);
  assert.deepEqual(withAppPorts(lock, { hello: 20300 }).apps, { hello: { port: 20300 } });
});

test("planning refuses changes the network cannot take, with every problem", async () => {
  const h = await harness();
  open.push(h);
  const base = spec(SPEC);
  const state = {
    stateVersion: 1 as const,
    instanceId: "net",
    createdAt: "2026-11-30T10:00:00.000Z",
    appliedSpecRevision: null,
    units: { global: { ...unit(0), kind: "sv" as const }, "bank-a": { ...unit(1), kind: "sv" as const } },
    departed: [],
    ready: null,
  };
  assert.throws(
    () => makePlan(h.ctx, { spec: base, specRevision: "r", state, lock: null, intents: {}, hostsRunning: false, dockerMiB: null }),
    (error: unknown) =>
      error instanceof ServiceError &&
      error.code === "invalid-spec" &&
      JSON.stringify(error.details).includes("exists as a sv") &&
      JSON.stringify(error.details).includes("cannot be removed or replaced"),
  );

  const crowded = spec({ ...SPEC, runtime: { portBase: 49000 }, units: [{ id: "global", kind: "sv" }] });
  const empty = { ...state, units: {} };
  const ok = makePlan(h.ctx, { spec: crowded, specRevision: "r", state: empty, lock: null, intents: {}, hostsRunning: false, dockerMiB: 7833 });
  assert.deepEqual(ok.plan.adds, ["global"]);
  assert.deepEqual(ok.plan.memory, { beforeMiB: 0, afterMiB: 4200, limitMiB: 7833 });
});

const idle: Activity = { planId: null, running: false, adds: [], removes: [], restarting: [], failed: {}, applyFailed: false };
const facts = {
  known: true,
  inSpec: true,
  condemned: false,
  intent: "running",
  networkIntent: "running",
  inRunningConfiguration: true,
  hostStatuses: ["running" as const],
  docker: { containers: [], stats: [], error: null },
  activity: idle,
};

test("unit status without asking the node", () => {
  assert.equal(statusWithoutProbe("a", facts), null, "hosts run: ask the node");
  assert.equal(statusWithoutProbe("a", { ...facts, docker: { containers: null, stats: null, error: "down" } })?.status, "unknown");
  assert.equal(statusWithoutProbe("a", { ...facts, hostStatuses: ["unknown"] })?.status, "unknown");
  assert.equal(statusWithoutProbe("a", { ...facts, hostStatuses: ["interrupted"] })?.status, "stopped");
  assert.equal(statusWithoutProbe("a", { ...facts, hostStatuses: ["failed"] })?.status, "failed");
  assert.equal(statusWithoutProbe("a", { ...facts, inSpec: false })?.status, "orphaned");
  assert.equal(statusWithoutProbe("a", { ...facts, condemned: true })?.status, "failed");
  assert.equal(statusWithoutProbe("a", { ...facts, known: false, inRunningConfiguration: false })?.status, "absent");
  assert.equal(statusWithoutProbe("a", { ...facts, intent: "stopped" })?.status, "stopped");
  assert.equal(statusWithoutProbe("a", { ...facts, activity: { ...idle, running: true, adds: ["a"] } })?.status, "joining");
  assert.equal(statusWithoutProbe("a", { ...facts, known: false, activity: { ...idle, running: true, adds: ["a"] } })?.status, "creating");
  assert.equal(statusWithoutProbe("a", { ...facts, activity: { ...idle, running: true, removes: ["a"] } })?.status, "removing");
  assert.equal(statusWithoutProbe("a", { ...facts, inRunningConfiguration: false, activity: { ...idle, failed: { a: "boom" } } })?.detail, "boom");
});

test("log lines: timestamp, level, and the unit they name", () => {
  const line = parseLogLine("2026-11-30 10:00:01,250 WARNING [participant bank-a] slow", "canton", ["bank-a", "bank-ab"], "fallback");
  assert.deepEqual(line, { at: "2026-11-30T10:00:01.250", host: "canton", unit: "bank-a", level: "WARN", text: "WARNING [participant bank-a] slow" });
  assert.equal(parseLogLine("bank-ab joined", "canton", ["bank-a", "bank-ab"], "x").unit, "bank-ab");
  assert.deepEqual(parseLogLine("plain text", "splice", ["bank-a"], "fallback"), {
    at: "fallback",
    host: "splice",
    unit: null,
    level: null,
    text: "plain text",
  });
});

test("a feature publishes only on its own topics", () => {
  const bus = new EventBus();
  const seen: string[] = [];
  const stop = bus.subscribe((topic) => seen.push(topic));
  bus.subscribe(() => {
    throw new Error("a broken subscriber");
  });
  const ledger = bus.scoped("ledger");
  ledger.publish("ledger/updates", {});
  assert.throws(() => ledger.publish("network", {}));
  assert.throws(() => ledger.publish("deploy/dars", {}));
  assert.throws(() => ledger.publish("ledger/", {}));
  assert.deepEqual(seen, ["ledger/updates"]);
  stop();
  bus.publish("network", {});
  assert.deepEqual(seen, ["ledger/updates"]);
});

test("a step's driver passes its signal and the time it has left to every call", async () => {
  const seen: { method: string; options: CallOptions }[] = [];
  const record =
    (method: string) =>
    async (...args: unknown[]): Promise<never> => {
      seen.push({ method, options: args.at(-1) as CallOptions });
      return undefined as never;
    };
  const driver = Object.fromEntries(
    ["preflight", "mergedConfig", "up", "stop", "down", "snapshot", "stats", "exec", "logs", "imageDigests"].map((method) => [method, record(method)]),
  ) as unknown as RuntimeDriver;
  const step = new AbortController();
  const bound = boundDriver(driver, step.signal, Date.now() + 5_000);
  const project = { project: "p", projectDirectory: "/u", dir: "/n", files: [], envFiles: [], profiles: [], allProfiles: [], env: {} };
  await bound.up(project, { services: ["postgres"] });
  await bound.snapshot("p", { timeoutMs: 100 });
  await bound.logs("c", { tail: 5 });
  await bound.down(project, { volumes: false });
  const [up, snapshot, logs, down] = seen;
  assert.ok(up !== undefined && snapshot !== undefined && logs !== undefined && down !== undefined);
  assert.deepEqual((up.options as { services?: string[] }).services, ["postgres"]);
  for (const call of seen) {
    assert.ok(call.options.signal instanceof AbortSignal, call.method);
    assert.ok((call.options.timeoutMs ?? 0) > 4_000 || call.method === "snapshot", call.method);
  }
  assert.equal(snapshot.options.timeoutMs, 100, "a shorter timeout of the caller's own is kept");
  assert.equal((logs.options as { tail?: number }).tail, 5);
  assert.equal((down.options as { volumes?: boolean }).volumes, false);
  step.abort();
  assert.ok(up.options.signal?.aborted, "cancelling the step aborts its calls");
});

test("the restart step is the one the layout marks, or else the first that says what it interrupts", () => {
  const def = (id: string, extra: Partial<StepDef> = {}): StepDef => ({
    id,
    class: "safe",
    title: id,
    interrupts: null,
    loses: null,
    deadlineMs: 1000,
    probe: async () => "done",
    act: async () => undefined,
    ...extra,
  });
  assert.equal(restartStepIndex([def("a", { interrupts: "x" }), def("b", { restartsHosts: true, class: "disruptive" })]), 1);
  assert.equal(restartStepIndex([def("a"), def("b", { interrupts: "x" })]), 1);
  assert.equal(restartStepIndex([def("a"), def("b", { class: "disruptive" })]), 1);
  assert.equal(restartStepIndex([def("a")]), -1);
});

test("a removed unit is put back with its seed entries where they were", () => {
  const before = {
    ...SPEC,
    seed: {
      parties: [
        { alias: "bob", on: "bank-b" },
        { alias: "ann", on: "bank-a" },
      ],
      users: [{ id: "bob-app", on: "bank-b", rights: [{ actAs: "bob" }] }],
      dars: [
        { path: "./a.dar", on: ["bank-b", "bank-a"] },
        { path: "./b.dar", on: ["bank-b"] },
      ],
    },
  };
  const removed = applyChanges(before, [{ op: "remove-unit", id: "bank-b" }]).raw;
  // Something else changed meanwhile: kept.
  const edited = { ...removed, units: [...(removed["units"] as unknown[]), { id: "issuer", kind: "validator" }] };
  const restored = restoreRemoved(edited, before, ["bank-b"]);
  assert.deepEqual(restored["units"], [...SPEC.units, { id: "issuer", kind: "validator" }]);
  assert.deepEqual(restored["seed"], before.seed);
  assert.deepEqual(restoreRemoved(removed, before, ["bank-b"]), before);
});

test("a project is this network's when its containers carry this network's instance and folder", async () => {
  const h = await harness();
  open.push(h);
  const labels = (instance: string, dir: string): Record<string, string> => ({ "sandtable.instance": instance, "sandtable.dir": dir });
  const state = {
    stateVersion: 1 as const,
    instanceId: "net-1",
    createdAt: "2026-11-30T10:00:00.000Z",
    appliedSpecRevision: null,
    units: {},
    departed: [],
    ready: null,
  };
  const canton = (containerLabels: Record<string, string>): DiscoveredContainer => ({
    name: "st-demo-canton",
    service: "canton",
    id: "c1",
    state: "running",
    exitCode: 0,
    startedAt: "2026-11-30T10:00:00Z",
    health: null,
    labels: containerLabels,
  });
  // Found by label with the runtime driver's listProjects.
  const found: DiscoveredProject = {
    project: "st-demo",
    containers: [canton(labels("net-1", h.ctx.network.dir))],
    networks: [],
    volumes: ["st-demo_postgres"],
  };
  h.world.discovered = [found, { project: "st-demo-other", containers: [canton(labels("net-9", "/x"))], networks: [], volumes: [] }];
  assert.deepEqual(await ownershipProblems(h.ctx, state, ["st-demo"]), []);
  // No labels at all: containers of an earlier version of this network.
  found.containers = [canton({})];
  assert.deepEqual(await ownershipProblems(h.ctx, state, ["st-demo"]), []);
  found.containers = [canton(labels("net-2", h.ctx.network.dir))];
  assert.match((await ownershipProblems(h.ctx, state, ["st-demo"]))[0]?.message ?? "", /holds containers of another network/);
  found.containers = [canton({ "sandtable.dir": "/elsewhere/.sandtable/demo" })];
  assert.match((await ownershipProblems(h.ctx, state, ["st-demo"]))[0]?.message ?? "", /another network \(\/elsewhere/);
  // A network state does not know yet takes over nothing, volumes included.
  found.containers = [];
  assert.match((await ownershipProblems(h.ctx, null, ["st-demo"]))[0]?.message ?? "", /0 containers and 1 volumes/);
  h.world.dockerDown = true;
  await assert.rejects(ownershipProblems(h.ctx, state, ["st-demo"]), (error: unknown) => error instanceof ServiceError && error.code === "node-unreachable");
});
