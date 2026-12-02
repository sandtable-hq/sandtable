import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { hostingRevision, parseSpec, revisionOf, type Lock, type NetworkSpec, type NetworkState, type StepDef, type UnitKind } from "@sandtable/model";
import { fakeDar } from "@sandtable/testkit";
import {
  EventBus,
  NetworkController,
  ServiceError,
  buildProgram,
  IDLE_HOOKS,
  mainPackageIdOf,
  makePlan,
  seedInputs,
  seedPending,
  sha256Hex,
} from "../src/index.ts";
import { harness, type Harness } from "./fakes.ts";

const PACKAGE = "a".repeat(64);
const open: Harness[] = [];
const dirs: string[] = [];
after(async () => {
  for (const item of open) await item.cleanup();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

test("a DAR's main package id is read from its manifest, compressed or not", () => {
  assert.equal(mainPackageIdOf(fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE })), PACKAGE);
  const longName = fakeDar({ name: "a-rather-long-application-name", version: "10.20.30", packageId: "b".repeat(64), deflate: false });
  assert.equal(mainPackageIdOf(longName), "b".repeat(64), "a Main-Dalf line wrapped at 72 bytes is joined");
  assert.throws(() => mainPackageIdOf(new TextEncoder().encode("not a zip")), /not a zip archive/);
});

function specOf(seed: unknown, extraUnits: unknown[] = []): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "demo",
    stack: "s",
    units: [{ id: "global", kind: "sv" }, { id: "bank-a", kind: "validator" }, { id: "bank-b", kind: "validator" }, ...extraUnits],
    seed,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

test("seed inputs: each entry's key and fingerprint per unit, and each DAR's lock entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-seed-inputs-"));
  dirs.push(dir);
  const dar = fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE });
  await writeFile(join(dir, "app-1.0.0.dar"), dar);
  const spec = specOf({
    parties: [{ alias: "alice", on: "bank-a" }],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
    dars: [{ path: "./app-1.0.0.dar", on: ["bank-a", "bank-b"] }],
  });
  const inputs = await seedInputs(spec, dir);
  // As the spec writes it: the same checkout in another folder has the same keys.
  const darKey = "dar:./app-1.0.0.dar";
  assert.deepEqual(inputs.wanted, {
    "bank-a": {
      "party:alice": await revisionOf({ alias: "alice", on: "bank-a" }),
      "user:alice-app": await revisionOf({ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }),
      [darKey]: sha256Hex(dar),
    },
    "bank-b": { [darKey]: sha256Hex(dar) },
  });
  assert.deepEqual(inputs.dars, { "./app-1.0.0.dar": { sha256: sha256Hex(dar), mainPackageId: PACKAGE } });
  assert.deepEqual(inputs.problems, []);

  const missing = await seedInputs(specOf({ dars: [{ path: "./gone.dar", on: ["bank-a"] }] }), dir);
  assert.equal(missing.problems[0]?.path, "seed.dars.0.path");
  assert.match(missing.problems[0]?.message ?? "", /cannot be read/);
});

test("seed inputs: a DAR named by URL is read from its checked copy and keyed by its URL; a declared sha256 must match", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-seed-inputs-"));
  dirs.push(dir);
  const dar = fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE });
  const sha256 = sha256Hex(dar);
  const url = "https://example.com/app-1.0.0.dar";
  const byUrl = specOf({ dars: [{ url, sha256, on: ["bank-a"] }] });

  const notYet = await seedInputs(byUrl, dir);
  assert.equal(notYet.problems[0]?.path, "seed.dars.0.url");
  assert.match(notYet.problems[0]?.message ?? "", /has not been downloaded into the project's folder yet: sandtable start and sandtable check download it/);

  await mkdir(join(dir, ".sandtable", "_downloads"), { recursive: true });
  await writeFile(join(dir, ".sandtable", "_downloads", `${sha256}.dar`), dar);
  const read = await seedInputs(byUrl, dir);
  assert.deepEqual(read.problems, []);
  assert.deepEqual(read.wanted, { "bank-a": { [`dar:${url}`]: sha256 } });
  assert.deepEqual(read.dars, { [url]: { sha256, mainPackageId: PACKAGE } });

  await writeFile(join(dir, "app.dar"), dar);
  assert.deepEqual((await seedInputs(specOf({ dars: [{ path: "./app.dar", sha256, on: ["bank-a"] }] }), dir)).problems, []);
  const wrong = await seedInputs(specOf({ dars: [{ path: "./app.dar", sha256: "f".repeat(64), on: ["bank-a"] }] }), dir);
  assert.deepEqual(wrong.problems, [{ path: "seed.dars.0.sha256", message: `./app.dar has sha256 ${sha256}, but the spec says ${"f".repeat(64)}` }]);
  assert.deepEqual(wrong.wanted, {}, "a DAR that does not match is never wanted");
});

test("a unit needs seeding when an entry is missing, failed, from another version, or its party is not recorded", () => {
  const unit = { instanceId: "u", kind: "validator" as const, intent: "running" as const, block: 1, parties: { alice: "alice::1" }, seed: {} };
  const done = { status: "done" as const, fingerprint: "f1", at: "2026-11-30T10:00:00.000Z" };
  assert.equal(seedPending(unit, undefined), false);
  assert.equal(seedPending(undefined, { "party:alice": "f1" }), true);
  assert.equal(seedPending({ ...unit, seed: { "party:alice": done } }, { "party:alice": "f1" }), false);
  assert.equal(seedPending({ ...unit, seed: { "party:alice": done } }, { "party:alice": "f2" }), true);
  assert.equal(seedPending({ ...unit, seed: { "party:alice": { ...done, status: "failed" } } }, { "party:alice": "f1" }), true);
  assert.equal(seedPending({ ...unit, parties: {}, seed: { "party:alice": done } }, { "party:alice": "f1" }), true);
});

test("a party hosted beyond its own validator is planned on it as a hosting entry, also when it goes back to one host", async () => {
  const spread = { alias: "alice", on: "bank-a", alsoOn: { "bank-b": "confirmation" as const } };
  const inputs = await seedInputs(specOf({ parties: [spread] }), "/nonexistent");
  assert.deepEqual(Object.keys(inputs.wanted["bank-a"] ?? {}), ["party:alice", "hosting:alice"]);
  assert.equal(inputs.wanted["bank-a"]?.["hosting:alice"], await hostingRevision(spread));
  assert.equal(inputs.wanted["bank-b"], undefined);
  // Defaults written out are not hosting beyond the validator's own.
  const plain = await seedInputs(specOf({ parties: [{ alias: "alice", on: "bank-a", permission: "submission", threshold: 1 }] }), "/nonexistent");
  assert.deepEqual(Object.keys(plain.wanted["bank-a"] ?? {}), ["party:alice"]);

  const done = { status: "done" as const, fingerprint: "f1", at: "2026-12-02T10:00:00.000Z" };
  const unit = {
    instanceId: "u",
    kind: "validator" as const,
    intent: "running" as const,
    block: 1,
    parties: { alice: "alice::1" },
    seed: { "party:alice": done, "hosting:alice": done },
  };
  // The party no longer asks for other hosts: the hosting is undone.
  assert.equal(seedPending(unit, { "party:alice": "f1" }), true);
  // A hosting record of a party no longer in the spec is left alone: seed only adds.
  assert.equal(seedPending({ ...unit, parties: { bob: "bob::1" }, seed: { "party:bob": done, "hosting:alice": done } }, { "party:bob": "f1" }), false);
});

function seededKinds(h: Harness): Record<string, UnitKind> {
  const step = (id: string): StepDef => ({
    id,
    class: "safe",
    title: id,
    interrupts: null,
    loses: null,
    deadlineMs: 1000,
    probe: async () => "done",
    act: async () => undefined,
  });
  const validator = h.ctx.kinds["validator"] as UnitKind;
  return {
    ...h.ctx.kinds,
    validator: {
      ...validator,
      steps: (action, unit) =>
        action === "seed"
          ? { prepare: [], settle: [step(`${unit.id}:seed-parties`), step(`${unit.id}:seed-users`), step(`${unit.id}:seed-dars`)] }
          : validator.steps(action, unit),
    },
  };
}

function runningState(units: string[]): NetworkState {
  return {
    stateVersion: 1,
    instanceId: "net",
    createdAt: "2026-11-30T10:00:00.000Z",
    appliedSpecRevision: null,
    units: Object.fromEntries(
      units.map((id, block) => [
        id,
        {
          instanceId: `u-${id}`,
          kind: id === "global" ? ("sv" as const) : ("validator" as const),
          intent: "running" as const,
          block,
          parties: {},
          seed: {},
          ...(id === "global" ? {} : { onboardingSecret: { value: `s-${id}`, issuedAt: "2026-11-30T10:00:00.000Z" } }),
          identity: { participantId: `${id}::1`, operatorParty: `op-${id}::1` },
        },
      ]),
    ),
    departed: [],
    ready: { configHash: "x", units, at: "2026-11-30T10:00:00.000Z" },
  };
}

test("seed is planned after the joins, parties for every unit first, then users, then DARs", async () => {
  const h = await harness(specOf({}));
  open.push(h);
  h.ctx.kinds = seededKinds(h);
  const spec = specOf({});
  const state = runningState(["global", "bank-a", "bank-b"]);
  const wanted = { "bank-a": { "party:alice": "f" }, "bank-b": { "party:bob": "f" } };
  const record = makePlan(h.ctx, { spec, specRevision: "r", state, lock: null, intents: {}, hostsRunning: true, dockerMiB: null, seed: wanted });
  // The hosts already run this configuration: only the seed.
  assert.equal(record.plan.title, "Seed bank-a, bank-b");
  assert.deepEqual(record.decisions.seeds, ["bank-a", "bank-b"]);
  assert.deepEqual(
    record.plan.steps.map((step) => step.id),
    ["bank-a:seed-parties", "bank-b:seed-parties", "bank-a:seed-users", "bank-b:seed-users", "bank-a:seed-dars", "bank-b:seed-dars"],
  );
  assert.ok(record.plan.steps.every((step) => step.class === "safe"));
  const program = buildProgram(h.ctx, spec, record.decisions, IDLE_HOOKS);
  assert.ok(program.every((step) => step.phase === "seed"));

  // Everything recorded as done in its current version: nothing to do.
  const seededState = runningState(["global", "bank-a", "bank-b"]);
  const done = { status: "done" as const, fingerprint: "f", at: "2026-11-30T10:00:00.000Z" };
  seededState.units["bank-a"] = { ...seededState.units["bank-a"]!, parties: { alice: "alice::1" }, seed: { "party:alice": done } };
  seededState.units["bank-b"] = { ...seededState.units["bank-b"]!, parties: { bob: "bob::1" }, seed: { "party:bob": done } };
  const none = makePlan(h.ctx, { spec, specRevision: "r", state: seededState, lock: null, intents: {}, hostsRunning: true, dockerMiB: null, seed: wanted });
  assert.deepEqual(none.plan.steps, []);

  // A parked unit is seeded when it comes back, not before.
  const parked = runningState(["global", "bank-a", "bank-b"]);
  parked.units["bank-b"] = { ...parked.units["bank-b"]!, intent: "stopped" };
  const partial = makePlan(h.ctx, { spec, specRevision: "r", state: parked, lock: null, intents: {}, hostsRunning: true, dockerMiB: null, seed: wanted });
  assert.deepEqual(partial.decisions.seeds, ["bank-a"]);
});

test("the lock follows the seed's DARs, and --frozen refuses a DAR that differs from it", async () => {
  const h = await harness(specOf({ dars: [{ path: "./app-1.0.0.dar", on: ["bank-a"] }] }));
  open.push(h);
  const first = fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE });
  await writeFile(join(h.dir, "app-1.0.0.dar"), first);
  const loose = await NetworkController.open(h.ctx, new EventBus(), { engine: { probeTimeoutMs: 1000 } });
  await loose.planFromSpec();
  await loose.engine.idle();
  await loose.close();
  const lock = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as Lock;
  assert.deepEqual(lock.dars, { "./app-1.0.0.dar": { sha256: sha256Hex(first), mainPackageId: PACKAGE } });

  await writeFile(join(h.dir, "app-1.0.0.dar"), fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE, build: "2" }));
  const frozen = await NetworkController.open(h.ctx, new EventBus(), { frozen: true, engine: { probeTimeoutMs: 1000 } });
  await assert.rejects(
    frozen.planFromSpec(),
    (error: unknown) =>
      error instanceof ServiceError &&
      error.code === "invalid-spec" &&
      JSON.stringify(error.details).includes("seed.dars.0.path") &&
      JSON.stringify(error.details).includes("the lock pins"),
  );
  await frozen.close();
  const unchanged = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as Lock;
  assert.deepEqual(unchanged.dars, lock.dars, "a frozen daemon never rewrites the lock");

  await h.writeSpec({ ...specOf({}), seed: { dars: [{ path: "./other.dar", on: ["bank-a"] }] } });
  await writeFile(join(h.dir, "other.dar"), fakeDar({ name: "other", version: "1.0.0", packageId: "d".repeat(64) }));
  const frozenAgain = await NetworkController.open(h.ctx, new EventBus(), { frozen: true, engine: { probeTimeoutMs: 1000 } });
  await assert.rejects(
    frozenAgain.planFromSpec(),
    (error: unknown) => error instanceof ServiceError && JSON.stringify(error.details).includes("is not in the lock"),
  );
  await frozenAgain.close();
});
