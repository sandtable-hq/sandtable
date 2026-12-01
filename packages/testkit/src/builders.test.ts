import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDPOINT_NAMES, NetworkStateSchema, UNIT_STATUSES, parseSpec } from "@sandtable/model";
import {
  TEST_STACK_ID,
  addValidatorsPlan,
  buildEnv,
  buildJournal,
  buildLedgerUpdate,
  buildLock,
  buildNetworkSnapshot,
  buildQualification,
  buildSpec,
  buildSpecInput,
  buildStackManifest,
  buildState,
  endpointsFor,
  memoryEstimateMiB,
  participantIdOf,
  planForChanges,
  removeUnitPlan,
  setIntentPlan,
} from "./builders.ts";
import { FakeClock, IdSequence, fakeFingerprint, fakeHex } from "./clock.ts";

test("a built spec is valid and has an sv and two validators by default", () => {
  const spec = buildSpec();
  assert.equal(spec.stack, TEST_STACK_ID);
  assert.deepEqual(
    spec.units.map((unit) => `${unit.kind}:${unit.id}`),
    ["sv:global", "validator:bank-a", "validator:bank-b"],
  );
  assert.ok(parseSpec(buildSpecInput({ validators: [] })).ok);
});

test("an invalid spec fixture throws with every problem", () => {
  assert.throws(
    () => buildSpec({ validators: ["sv", "Bad"] }),
    (error: Error) => /units\.1\.id/.test(error.message) && /units\.2\.id/.test(error.message),
  );
});

test("state follows the spec: blocks in spec order, intents, secrets only for validators", () => {
  const spec = buildSpec({ validators: ["bank-a", "issuer"] });
  const state = buildState(spec, { intents: { issuer: "stopped" } });
  assert.ok(NetworkStateSchema.safeParse(state).success);
  assert.equal(state.units.global?.block, 0);
  assert.equal(state.units.issuer?.block, 2);
  assert.equal(state.units.issuer?.intent, "stopped");
  assert.equal(state.units.global?.onboardingSecret, undefined);
  assert.ok(state.units["bank-a"]?.onboardingSecret);
  assert.deepEqual(state.ready?.units, ["global", "bank-a"]);
});

test("a snapshot is consistent with spec and state", () => {
  const spec = buildSpec({ validators: ["bank-a", "issuer", "late"] });
  const state = buildState(spec, {
    include: ["global", "bank-a", "issuer"],
    intents: { issuer: "stopped" },
    departed: [{ id: "old", instanceId: "old-1", kind: "validator", participantId: participantIdOf("old"), removedAt: "2026-01-01T00:00:00.000Z" }],
  });
  const snapshot = buildNetworkSnapshot({ spec, state });
  const status = Object.fromEntries(snapshot.units.map((unit) => [unit.id, unit.status]));
  assert.deepEqual(status, { global: "running", "bank-a": "running", issuer: "stopped", late: "absent" });
  for (const unit of snapshot.units) assert.ok(UNIT_STATUSES.includes(unit.status));
  assert.deepEqual(snapshot.hosts.find((host) => host.name === "canton")?.units, ["global", "bank-a"]);
  assert.deepEqual(snapshot.hosts.find((host) => host.name === "postgres")?.units, ["global", "bank-a", "issuer"]);
  assert.deepEqual(snapshot.links, [
    { from: "bank-a", to: "global", state: "connected" },
    { from: "issuer", to: "global", state: "disconnected" },
    { from: "late", to: "global", state: "disconnected" },
  ]);
  assert.equal(snapshot.departed[0]?.id, "old");
  assert.equal(snapshot.units.find((unit) => unit.id === "issuer")?.portBase, 20200);
  assert.equal(snapshot.memory?.usedMiB, memoryEstimateMiB(1));
});

test("endpoints follow the port offsets and say which have no auth", () => {
  const sv = endpointsFor("sv", 20000);
  assert.deepEqual(
    sv.map((endpoint) => `${endpoint.name} ${endpoint.address} ${endpoint.auth}`),
    [
      `${ENDPOINT_NAMES.jsonApi} http://127.0.0.1:20075 token`,
      `${ENDPOINT_NAMES.ledgerApi} 127.0.0.1:20001 token`,
      `${ENDPOINT_NAMES.adminApi} 127.0.0.1:20002 none`,
      `${ENDPOINT_NAMES.validatorApi} http://127.0.0.1:20003 token`,
      `${ENDPOINT_NAMES.svApi} http://127.0.0.1:20014 token`,
      `${ENDPOINT_NAMES.scanApi} http://127.0.0.1:20012 none`,
    ],
  );
  assert.equal(endpointsFor("validator", 20100).length, 4);
});

test("a plan for several changes has one restart that waits for approval", () => {
  const plan = planForChanges(
    [
      { op: "add-validator", id: "bank-c" },
      { op: "add-validator", id: "bank-d" },
      { op: "set-intent", id: "issuer", intent: "stopped" },
    ],
    { running: ["global", "bank-a", "issuer"] },
  );
  assert.equal(plan.title, "Add validators bank-c and bank-d; Park issuer");
  assert.equal(plan.state, "awaiting-approval");
  const disruptive = plan.steps.filter((step) => step.class === "disruptive");
  assert.equal(disruptive.length, 1);
  assert.equal(plan.restart?.stepId, disruptive[0]?.id);
  assert.match(disruptive[0]?.interrupts ?? "", /global, bank-a and issuer/);
  assert.deepEqual(plan.adds, ["bank-c", "bank-d"]);
  assert.deepEqual(plan.memory && [plan.memory.beforeMiB, plan.memory.afterMiB], [memoryEstimateMiB(2), memoryEstimateMiB(3)]);
});

test("removing a unit is destructive and says what is lost", () => {
  const plan = removeUnitPlan("bank-a", { running: ["global", "bank-a"] });
  const destructive = plan.steps.filter((step) => step.class === "destructive");
  assert.equal(destructive.length, 1);
  assert.equal(destructive[0]?.state, "awaiting-approval");
  assert.match(destructive[0]?.loses ?? "", /participant-bank-a/);
  assert.deepEqual(plan.removes, ["bank-a"]);
  assert.equal(setIntentPlan("bank-a", "running").title, "Bring back bank-a");
  assert.equal(addValidatorsPlan(["x"]).steps[0]?.title, "Issue an onboarding secret for x");
});

test("taking a validator offline and bringing it online restart nothing and run without approval", () => {
  const offline = setIntentPlan("bank-a", "offline", { running: ["global", "bank-a"] });
  assert.equal(offline.title, "Take bank-a offline");
  assert.deepEqual([offline.state, offline.restart, offline.memory], ["running", null, null]);
  assert.ok(offline.steps.every((step) => step.class === "safe"));
  assert.match(offline.steps.at(-1)?.interrupts ?? "", /bank-a stops seeing and confirming transactions/);
  const online = setIntentPlan("bank-a", "running", { running: ["global", "bank-a"], offline: ["bank-a"] });
  assert.equal(online.title, "Bring bank-a online");
  assert.deepEqual([online.state, online.restart], ["running", null]);
  assert.equal(setIntentPlan("bank-a", "running").restart?.hosts.length, 2, "without it, running again is bringing a parked one back");
});

test("only adopting objects runs without approval", () => {
  const plan = planForChanges([{ op: "adopt-party", party: { alias: "carol", on: "bank-a" } }]);
  assert.equal(plan.state, "running");
  assert.equal(plan.restart, null);
  assert.equal(planForChanges([]).state, "done");
});

test("a journal is valid and ends as the operation did", () => {
  const plan = addValidatorsPlan(["bank-c"]);
  const done = buildJournal(plan);
  assert.deepEqual(
    done.map((entry) => entry.event),
    ["operation-started", "approved", ...plan.steps.flatMap(() => ["step-started", "step-finished"]), "operation-finished"],
  );
  const failed = buildJournal(plan, { outcome: "failed" });
  assert.deepEqual(
    failed.slice(-3).map((entry) => entry.event),
    ["step-failed", "rolled-back", "operation-finished"],
  );
  const clock = new FakeClock("2026-02-01T00:00:00.000Z", { stepMs: 500 });
  assert.equal(buildJournal(plan, { clock })[1]?.at, "2026-02-01T00:00:00.500Z");
});

test("lock, stack manifest, qualification, env, and ledger builders give valid objects", () => {
  const spec = buildSpec();
  assert.deepEqual(buildLock(spec).portBlocks, { global: 0, "bank-a": 1, "bank-b": 2 });
  assert.equal(buildStackManifest().id, TEST_STACK_ID);
  assert.equal(buildQualification("s", { lifecycle: { passed: true } }).results.lifecycle?.passed, true);
  const env = buildEnv(buildNetworkSnapshot({ spec }));
  assert.deepEqual(
    env.units.map((unit) => unit.id),
    ["global", "bank-a", "bank-b"],
  );
  const update = buildLedgerUpdate();
  assert.deepEqual(update.header.templates, ["pkg:Main:Asset"]);
});

test("ids and hex are deterministic", () => {
  const ids = new IdSequence("plan");
  assert.deepEqual([ids.next(), ids.next()], ["plan-0001", "plan-0002"]);
  assert.equal(fakeHex("a", 20), fakeHex("a", 20));
  assert.notEqual(fakeHex("a"), fakeHex("b"));
  assert.match(fakeFingerprint("x"), /^1220[0-9a-f]{64}$/);
  const clock = new FakeClock();
  clock.advance(1500);
  assert.equal(clock.now().toISOString(), "2026-01-01T00:00:01.500Z");
  assert.throws(() => clock.advance(-1));
});
