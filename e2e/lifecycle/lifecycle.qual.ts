// Qualification suite: lifecycle (PLAN.md sections 16 and 18, M1 exit). Runs against a real network
// through the daemon's control API only:
//
//   1. minimal comes up
//   2. three validators are added in one plan, with one restart of the shared hosts
//   3. one is parked and brought back with the same identity
//   4. one is removed only after its plan is approved, and stays visible as departed
//   5. the same id is added again and gets a new identity
//   6. an invalid validator is refused before anything restarts
//   7. a validator whose hosts cannot start is rolled back
//   8. with SANDTABLE_QUAL_TEN_VALIDATORS=1, the network grows to ten validators
//
// Run with `npm run qualify -- lifecycle`. Needs Docker with about 6 GB free and apps/daemon.
// Assumptions about the daemon that are not settled by the model are marked "Assumes".

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { coreRoutes, type NetworkSnapshot, type Plan } from "@sandtable/model";
import { ControlApiError } from "@sandtable/testkit";
import {
  applyChanges,
  approveWaiting,
  bringUp,
  change,
  duplicateProblems,
  identities,
  restartEpisodes,
  unitOf,
  waitForNetwork,
  waitForPlan,
} from "../harness/control.ts";
import { QUAL_ENV } from "../harness/context.ts";
import { squatPort } from "../harness/faults.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-life";
const PORT_BASE = 30000;
const JSON_API_OFFSET = 75;

let suite: Suite;

before(async () => {
  suite = await openSuite("lifecycle", { name: NETWORK, portBase: PORT_BASE, validators: [] });
});

after(async () => {
  await suite?.close();
});

const client = () => suite.daemon.client;
const network = (): Promise<NetworkSnapshot> => client().call(coreRoutes.network);
const allRunning = (snapshot: NetworkSnapshot): boolean =>
  snapshot.units.filter((unit) => unit.inSpec && unit.intent === "running").every((unit) => unit.status === "running" && unit.activity === null) &&
  snapshot.hosts.every((host) => host.status === "running");

test("minimal comes up", async () => {
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "done", JSON.stringify(plan.steps.filter((step) => step.state !== "done")));
  const up = await waitForNetwork(client(), "the sv unit to run", allRunning, 5 * MINUTE);
  assert.equal(up.units.length, 1);
  assert.equal(up.units[0]?.kind, "sv");
  assert.ok(up.units[0]?.participantId);
  assert.equal(up.appliedSpecRevision, up.specRevision);
  assert.deepEqual(duplicateProblems(up), []);
});

test("three validators are added in one plan with one restart", async () => {
  const from = suite.events.events.length;
  const plan = await change(client(), [
    { op: "add-validator", id: "q-a" },
    { op: "add-validator", id: "q-b" },
    { op: "add-validator", id: "q-c" },
  ]);
  assert.ok(plan.restart, "the plan says it restarts the shared hosts");
  assert.deepEqual([...plan.adds].sort(), ["q-a", "q-b", "q-c"]);
  assert.equal(plan.steps.filter((step) => step.class === "disruptive").length, 1, "one disruptive step: the restart");
  assert.ok(plan.memory, "the plan shows the memory estimate");
  const done = await waitForPlan(client(), (await approveWaiting(client(), plan)).id, PLAN_TIMEOUT);
  assert.equal(done.state, "done");
  const after = await waitForNetwork(client(), "the three validators to run", allRunning, 5 * MINUTE);
  for (const id of ["q-a", "q-b", "q-c"]) {
    const unit = unitOf(after, id);
    assert.equal(unit.status, "running");
    assert.ok(unit.participantId?.startsWith(`${id}::`), `${id} has its own participant`);
    assert.ok(unit.operatorParty);
  }
  // Assumes: the daemon publishes network snapshots while the restart runs (UnitSnapshot.activity).
  assert.equal(restartEpisodes(suite.events.all<NetworkSnapshot>("network").slice(from)), 1);
  assert.deepEqual(duplicateProblems(after), []);
});

test("a parked validator keeps its identity and comes back", async () => {
  const before = identities(await network());
  const park = await applyChanges(client(), [{ op: "set-intent", id: "q-b", intent: "stopped" }], PLAN_TIMEOUT);
  assert.equal(park.state, "done");
  const parked = await waitForNetwork(client(), "q-b to be parked", (snapshot) => unitOf(snapshot, "q-b").status === "stopped", 5 * MINUTE);
  assert.equal(unitOf(parked, "q-b").intent, "stopped");
  assert.equal(parked.hosts.find((host) => host.name === "canton")?.units.includes("q-b"), false);
  assert.ok(allRunning(parked), "every other unit runs");

  const resume = await applyChanges(client(), [{ op: "set-intent", id: "q-b", intent: "running" }], PLAN_TIMEOUT);
  assert.equal(resume.state, "done");
  const back = await waitForNetwork(client(), "q-b to run again", allRunning, 5 * MINUTE);
  assert.deepEqual(identities(back), before);
});

test("a validator is removed only after its plan is approved, and stays visible as departed", async () => {
  const participant = unitOf(await network(), "q-c").participantId;
  const plan = await change(client(), [{ op: "remove-unit", id: "q-c" }]);
  const destructive = plan.steps.filter((step) => step.class === "destructive");
  assert.ok(destructive.length > 0, "removal has a destructive step");
  assert.ok(
    destructive.every((step) => step.state === "awaiting-approval" && step.loses),
    "each says what it loses and waits",
  );

  // Nothing is removed while the plan waits.
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  const waiting = await network();
  assert.equal(unitOf(waiting, "q-c").participantId, participant);
  assert.equal((await client().call(coreRoutes.plan, { params: { id: plan.id } })).state, "awaiting-approval");

  const done = await waitForPlan(client(), (await approveWaiting(client(), plan)).id, PLAN_TIMEOUT);
  assert.equal(done.state, "done");
  const after = await waitForNetwork(client(), "q-c to depart", (snapshot) => !snapshot.units.some((unit) => unit.id === "q-c"), 5 * MINUTE);
  const departed = after.departed.filter((unit) => unit.id === "q-c");
  assert.equal(departed.length, 1);
  assert.equal(departed[0]?.participantId, participant);
  assert.ok(allRunning(after));
});

test("the same id comes back as a new identity", async () => {
  const before = await network();
  const old = before.departed.find((unit) => unit.id === "q-c");
  const plan = await applyChanges(client(), [{ op: "add-validator", id: "q-c" }], PLAN_TIMEOUT);
  assert.equal(plan.state, "done");
  const after = await waitForNetwork(client(), "q-c to run again", allRunning, 5 * MINUTE);
  const again = unitOf(after, "q-c");
  assert.notEqual(again.participantId, old?.participantId);
  assert.notEqual(again.instanceId, old?.instanceId);
  assert.equal(after.departed.filter((unit) => unit.id === "q-c").length, 1, "the old instance is still departed");
  assert.deepEqual(duplicateProblems(after), []);
});

test("an invalid validator is refused before anything restarts", async () => {
  const before = await network();
  await assert.rejects(change(client(), [{ op: "add-validator", id: "participant" }]), (error: unknown) => {
    assert.ok(error instanceof ControlApiError);
    assert.equal(error.code, "invalid-spec");
    assert.ok(Array.isArray(error.details) && error.details.length > 0, "the problems are listed");
    return true;
  });
  const after = await network();
  assert.equal(after.specRevision, before.specRevision);
  assert.deepEqual(identities(after), identities(before));
});

test("a validator whose hosts cannot start is rolled back to the last configuration that became ready", async () => {
  const before = await network();
  const plan = await change(client(), [{ op: "add-validator", id: "q-d" }]);
  const port = await newUnitPort("q-d");
  // Take q-d's JSON API port once the restart starts, after pre-flight has passed, so the Canton host
  // cannot publish it. Assumes: the daemon checks free ports before the restart step, and a host
  // that cannot start makes the restart step fail and roll back (PLAN.md section 6.2, step 6).
  const from = suite.events.events.length;
  const approved = await approveWaiting(client(), plan);
  await suite.events.waitFor<Plan>(
    "plan",
    (event) => event.id === approved.id && event.steps.some((step) => step.id === approved.restart?.stepId && step.state === "running"),
    { timeoutMs: 5 * MINUTE, from },
  );
  const squatter = await squatPort(port);
  let failed: Plan;
  try {
    failed = await waitForPlan(client(), approved.id, PLAN_TIMEOUT);
  } finally {
    await squatter.close();
  }
  assert.equal(failed.state, "failed");
  assert.ok(
    failed.steps.some((step) => step.state === "failed" && step.detail),
    "the failed step says why",
  );
  const after = await waitForNetwork(
    client(),
    "the other units to run again",
    (snapshot) => before.units.every((unit) => unitOf(snapshot, unit.id).status === "running"),
    10 * MINUTE,
  );
  for (const unit of before.units) assert.equal(unitOf(after, unit.id).participantId, unit.participantId, `${unit.id} kept its identity`);
  assert.notEqual(after.units.find((unit) => unit.id === "q-d")?.status, "running");

  // Leave the network as it was: q-d's databases go with an approved removal.
  const cleanup = await applyChanges(client(), [{ op: "remove-unit", id: "q-d" }], PLAN_TIMEOUT);
  assert.equal(cleanup.state, "done");
});

if (process.env[QUAL_ENV.tenValidators] === "1") {
  test("the network grows to ten validators in one plan", async () => {
    const current = (await network()).units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
    const added = Array.from({ length: 10 - current.length }, (_, index) => `q-x${index + 1}`);
    const plan = await applyChanges(
      client(),
      added.map((id) => ({ op: "add-validator", id })),
      PLAN_TIMEOUT,
    );
    assert.equal(plan.state, "done");
    const after = await waitForNetwork(client(), "ten validators to run", allRunning, 10 * MINUTE);
    assert.equal(after.units.filter((unit) => unit.kind === "validator" && unit.status === "running").length, 10);
    assert.ok(after.memory, "memory is reported");
    assert.deepEqual(duplicateProblems(after), []);
  });
}

// The host port of a unit's JSON Ledger API: from its endpoints once the daemon reports them, or
// from its block (PLAN.md section 6.5).
async function newUnitPort(id: string): Promise<number> {
  const snapshot = await waitForNetwork(
    client(),
    `${id} to have a port block`,
    (current) => current.units.some((unit) => unit.id === id && unit.portBase !== null),
    MINUTE,
  ).catch(() => null);
  const unit = snapshot?.units.find((item) => item.id === id);
  if (unit?.portBase != null) return unit.portBase + JSON_API_OFFSET;
  throw new Error(`the daemon does not report ${id}'s port block before it starts, so its port cannot be taken`);
}
