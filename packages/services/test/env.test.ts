import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { CORE_TOPICS, EnvSchema, type Env, type NetworkSpecInput, type Plan, type UnitKind } from "@sandtable/model";
import { readSpec } from "@sandtable/store";
import { EventBus, NetworkController, ServiceError } from "../src/index.ts";
import { SPEC, harness, type Harness } from "./fakes.ts";

const open: Harness[] = [];
const networks: NetworkController[] = [];
after(async () => {
  for (const network of networks) await network.close();
  for (const item of open) await item.cleanup();
});

const SEEDED: NetworkSpecInput = {
  ...SPEC,
  seed: {
    users: [
      { id: "alice-app", on: "bank-a", rights: [] },
      { id: "ops", on: "bank-a", rights: [{ participantAdmin: true }] },
      { id: "bob-app", on: "bank-b", rights: [] },
    ],
  },
};

async function setup(spec: unknown = SEEDED, prepare: (h: Harness) => void = () => undefined) {
  const h = await harness(spec);
  open.push(h);
  prepare(h);
  const bus = new EventBus();
  const envEvents: Env[] = [];
  bus.subscribe((topic, data) => {
    if (topic === CORE_TOPICS.env) envEvents.push(data as Env);
  });
  const network = await NetworkController.open(h.ctx, bus, { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1, followIntervalMs: 20 });
  networks.push(network);
  return { h, network, bus, envEvents };
}

async function approveAll(network: NetworkController, plan: Plan): Promise<Plan> {
  await network.engine.idle();
  const current = network.plan(plan.id);
  const steps = current.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);
  if (steps.length > 0) await network.approve(plan.id, { specRevision: current.specRevision, steps });
  await network.engine.idle();
  return network.plan(plan.id);
}

async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function readEnvFile(h: Harness): Promise<Env | null> {
  try {
    return EnvSchema.parse(JSON.parse(await readFile(h.ctx.network.env, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

test("env is the versioned contract: each unit's kind, endpoints, parties, seeded users, and admin token", async () => {
  const { network } = await setup();
  assert.deepEqual((await network.env()).units, [], "nothing before the network exists");
  assert.equal((await approveAll(network, await network.planFromSpec())).state, "done");
  const env = await network.env();
  assert.deepEqual(EnvSchema.parse(env), env);
  assert.equal(env.version, 1);
  assert.deepEqual(
    env.units.map((unit) => [unit.id, unit.kind, unit.users]),
    [
      ["global", "sv", []],
      ["bank-a", "validator", ["alice-app", "ops"]],
      ["bank-b", "validator", ["bob-app"]],
    ],
  );
  assert.ok(env.units.every((unit) => unit.adminToken === "token-for-ledger-api-user"));
});

test("env lists each app with its created validators, allocated parties by alias, and users", async () => {
  const network2 = {
    apiVersion: "sandtable/v2",
    name: "demo",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: "registry.app.json" }],
    validators: [{ id: "bank-a" }],
    seed: { parties: [{ alias: "alice", on: "bank-a" }] },
  };
  const registry = {
    apiVersion: "sandtable-app/v1",
    app: "registry",
    title: "Token registry",
    synchronizer: "global",
    validators: [{ id: "issuer" }],
    seed: { parties: [{ alias: "registry-admin", on: "issuer" }], users: [{ id: "registry-app", on: "issuer", rights: [] }] },
  };
  const { network } = await setup(network2, (h) => {
    writeFileSync(join(h.dir, "registry.app.json"), `${JSON.stringify(registry, null, 2)}\n`);
  });
  assert.deepEqual(
    (await network.env()).apps,
    [{ id: "registry", title: "Token registry", validators: [], parties: {}, users: ["registry-app"] }],
    "nothing created yet",
  );
  assert.equal((await approveAll(network, await network.planFromSpec())).state, "done");
  const env = await network.env();
  assert.deepEqual(EnvSchema.parse(env), env);
  assert.equal(env.apps.length, 1);
  const app = env.apps[0] ?? assert.fail();
  // The fake nodes allocate no party, so the app's parties come from the units' (model envAppsOf).
  assert.deepEqual([app.id, app.validators, app.users], ["registry", ["issuer"], ["registry-app"]]);
  assert.deepEqual(app.parties, env.units.find((unit) => unit.id === "issuer")?.parties);
});

test("a token is minted for any user on a unit that has a Ledger API, and refused for a unit that has none or does not exist", async () => {
  const { network } = await setup(SEEDED, (h) => {
    // The sv unit without a Ledger API, as a synchronizer unit will be.
    const sv = h.ctx.kinds["sv"] as UnitKind;
    h.ctx.kinds = {
      ...h.ctx.kinds,
      sv: { ...sv, contribute: (input) => ({ ...sv.contribute(input), ports: sv.contribute(input).ports.filter((port) => port.name !== "json-api") }) },
    };
  });
  await assert.rejects(network.token({ unit: "bank-a", user: "alice-app" }), (error: unknown) => {
    assert.ok(error instanceof ServiceError);
    assert.equal(error.code, "not-found");
    assert.match(error.message, /bank-a has not been created yet/);
    return true;
  });
  await approveAll(network, await network.planFromSpec());
  assert.deepEqual(await network.token({ unit: "bank-a", user: "alice-app" }), {
    unit: "bank-a",
    user: "alice-app",
    audience: "https://canton.network.global",
    token: "token-for-alice-app",
  });
  assert.equal((await network.token({ unit: "bank-b", user: "someone-else" })).token, "token-for-someone-else", "the user need not be in the spec");
  await assert.rejects(
    network.token({ unit: "bank-z", user: "a" }),
    (error: unknown) => error instanceof ServiceError && error.code === "not-found" && /network demo has no unit bank-z/.test(error.message),
  );
  await assert.rejects(
    network.token({ unit: "global", user: "a" }),
    (error: unknown) => error instanceof ServiceError && error.code === "invalid-request" && /no Ledger API/.test(error.message),
  );
});

test("env.json is written owner-only once the network exists, and again after every plan that changes it", async () => {
  const { h, network, envEvents } = await setup();
  assert.equal(await readEnvFile(h), null, "no network, no file");
  const created = await approveAll(network, await network.planFromSpec());
  assert.equal(created.state, "done");
  await waitUntil(async () => (await readEnvFile(h))?.units.length === 3);
  assert.equal((await stat(h.ctx.network.env)).mode & 0o777, 0o600);
  assert.deepEqual(await readEnvFile(h), await network.env());
  await waitUntil(() => envEvents.at(-1)?.units.length === 3);
  const published = envEvents.length;

  // A plan that changes nothing in env writes and publishes nothing new.
  await network.planFromSpec();
  await network.engine.idle();
  await network.syncEnv();
  assert.equal(envEvents.length, published);

  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const added = await approveAll(network, await network.change({ baseRevision: read.revision, changes: [{ op: "add-validator", id: "issuer" }] }));
  assert.equal(added.state, "done", JSON.stringify(added.steps));
  await waitUntil(async () => (await readEnvFile(h))?.units.some((unit) => unit.id === "issuer") === true);
  await waitUntil(() => envEvents.at(-1)?.units.some((unit) => unit.id === "issuer") === true);
  assert.deepEqual(envEvents.at(-1), await readEnvFile(h), "the event carries what the file holds");
});

test("a daemon that starts on an existing network writes env.json at once, and a failure is logged once", async () => {
  const first = await setup();
  await approveAll(first.network, await first.network.planFromSpec());
  await first.network.close();
  await rm(first.h.ctx.network.env, { force: true });

  const again = await NetworkController.open(first.h.ctx, new EventBus(), { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 });
  networks.push(again);
  assert.equal((await readEnvFile(first.h))?.units.length, 3, "written while opening");

  // A spec that no longer parses: env cannot be known, so the file is left as it was.
  const before = await readFile(first.h.ctx.network.env, "utf8");
  await first.h.writeSpec({ apiVersion: "sandtable/v2" });
  await again.syncEnv();
  await again.syncEnv();
  assert.equal(await readFile(first.h.ctx.network.env, "utf8"), before);
  assert.equal(first.h.logs.filter((line) => line.includes("env.json not written")).length, 1);
});
