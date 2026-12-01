// Qualification suite for the network feature: the UI part of the M1 exit (PLAN.md section 18), run
// against a real daemon through the same routes the screen and the CLI use. It adds three validators
// in one plan and checks that the plan restarts the shared processes once, parks one and brings it
// back with the same identity, and removes one after approving exactly its plan's steps.
//
// It changes a real network, and the removal deletes data, so it runs only when asked for by name:
//
//   SANDTABLE_QUALIFY=network \
//   SANDTABLE_URL=http://127.0.0.1:<daemon port> \
//   SANDTABLE_TOKEN=<session token> \
//   SANDTABLE_NETWORK=<network name> \
//   node --test e2e/network/network.qual.ts
//
// SANDTABLE_NETWORK must name the network the daemon serves, so the suite never acts on another one.
// The network needs a running SV and memory for three more validators: the suite checks the estimate
// first and stops if pre-flight would refuse. It leaves the validators it added and kept, named
// qual-*, in the network: removing them deletes data, so a person decides that.
//
// Not run by `npm test`, which takes only *.test.ts files.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coreRoutes,
  pathOf,
  tokenHeaderValue,
  TOKEN_HEADER,
  type ApiErrorBody,
  type NetworkChange,
  type NetworkSnapshot,
  type Plan,
  type RouteDef,
  type UnitSnapshot,
} from "@sandtable/model";
import { checkNewValidatorIds, networkRoutes, runningValidators } from "@sandtable/feature-network/shared";

const env = {
  qualify: process.env.SANDTABLE_QUALIFY ?? "",
  url: process.env.SANDTABLE_URL ?? "",
  token: process.env.SANDTABLE_TOKEN ?? "",
  network: process.env.SANDTABLE_NETWORK ?? "",
};
const enabled = env.qualify.split(",").includes("network") && env.url !== "" && env.token !== "" && env.network !== "";
const skip = enabled ? false : "set SANDTABLE_QUALIFY=network, SANDTABLE_URL, SANDTABLE_TOKEN, and SANDTABLE_NETWORK to run it";

// A plan that restarts the shared processes takes one to two minutes; with onboarding, more.
const PLAN_DEADLINE_MS = 15 * 60_000;
const POLL_MS = 2000;
const ADDED = ["qual-a", "qual-b", "qual-c"] as const;

interface CallInput<Body> {
  params?: Record<string, string>;
  body?: Body;
  query?: Record<string, string>;
}

async function call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Body> = {}): Promise<Response> {
  const url = new URL(pathOf(route, input.params ?? {}), env.url);
  for (const [name, value] of Object.entries(input.query ?? {})) url.searchParams.set(name, value);
  const headers: Record<string, string> = { Accept: "application/json", [TOKEN_HEADER]: tokenHeaderValue(env.token) };
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = { method: route.method, headers };
  if (input.body !== undefined) init.body = JSON.stringify(input.body);
  const response = await fetch(url, init);
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = (data as Partial<ApiErrorBody>).error;
    throw new Error(`${route.method} ${url.pathname}: ${error?.code ?? response.status} ${error?.message ?? ""} ${JSON.stringify(error?.details ?? null)}`);
  }
  return data as Response;
}

function network(): Promise<NetworkSnapshot> {
  return call(coreRoutes.network);
}

function unit(snapshot: NetworkSnapshot, id: string): UnitSnapshot {
  const found = snapshot.units.find((u) => u.id === id);
  assert.ok(found, `the daemon lists ${id}`);
  return found;
}

// Writes the changes against the revision on disk and returns the plan, which waits for approval.
async function plan(changes: NetworkChange[]): Promise<Plan> {
  const { specRevision } = await network();
  const made = await call(coreRoutes.changeNetwork, { body: { baseRevision: specRevision, changes } });
  assert.equal(made.state, "awaiting-approval", `plan ${made.id} waits for approval before anything disruptive runs`);
  return made;
}

// Approves exactly the steps that wait, for the plan's revision, and waits until the plan ends.
async function approveAndWait(made: Plan): Promise<Plan> {
  const steps = made.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id);
  assert.ok(steps.length > 0, `plan ${made.id} has steps that wait for approval`);
  await call(coreRoutes.approvePlan, { params: { id: made.id }, body: { specRevision: made.specRevision, steps } });
  const deadline = Date.now() + PLAN_DEADLINE_MS;
  for (;;) {
    const current = await call(coreRoutes.plan, { params: { id: made.id } });
    if (current.state === "done" || current.state === "failed" || current.state === "cancelled") {
      const steps = current.steps.map((s) => `${s.id} ${s.state}${s.detail ? ` (${s.detail})` : ""}`).join("; ");
      assert.equal(current.state, "done", `plan ${made.id} ended ${current.state}: ${steps}`);
      return current;
    }
    assert.ok(Date.now() < deadline, `plan ${made.id} did not end within ${PLAN_DEADLINE_MS / 60_000} minutes`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function restartSteps(made: Plan): string[] {
  return made.steps.filter((s) => s.id === made.restart?.stepId).map((s) => s.id);
}

test("network: add three validators in one plan with one restart, park and bring one back, remove one", { skip }, async (t) => {
  const start = await network();
  assert.equal(start.name, env.network, "the daemon serves the network named in SANDTABLE_NETWORK");
  assert.equal(start.layout, "shared");
  const sv = start.units.find((u) => u.kind === "sv");
  assert.ok(sv && sv.status === "running", "the SV runs");
  const check = checkNewValidatorIds([...ADDED], start);
  assert.deepEqual(check.problems, [], "the qual-* ids are free");

  await t.test("the estimate for three more validators fits in what Docker has", async () => {
    const report = await call(networkRoutes.estimate, { query: { validators: String(runningValidators(start) + ADDED.length) } });
    assert.notEqual(report.verdict, "exceeds", report.message);
    assert.notEqual(report.verdict, "unknown", report.message);
  });

  await t.test("three validators are added by one plan that restarts the shared processes once", async () => {
    const made = await plan(ADDED.map((id) => ({ op: "add-validator", id })));
    assert.deepEqual([...made.adds].sort(), [...ADDED]);
    assert.ok(made.restart, "the plan restarts the shared processes");
    assert.equal(restartSteps(made).length, 1, "one restart step");
    assert.ok(made.memory && made.memory.afterMiB > made.memory.beforeMiB, "the plan states the memory it needs");
    await approveAndWait(made);
    const after = await network();
    for (const id of ADDED) {
      const added = unit(after, id);
      assert.equal(added.status, "running", `${id} runs`);
      assert.ok(added.participantId, `${id} has a participant id`);
      assert.equal(after.links.find((l) => l.from === id)?.state, "connected", `${id} is connected to the synchronizer`);
    }
    assert.equal(after.appliedSpecRevision, after.specRevision);
  });

  await t.test("a parked validator keeps its identity and comes back with it", async () => {
    const before = unit(await network(), "qual-b");
    await approveAndWait(await plan([{ op: "set-intent", id: "qual-b", intent: "stopped" }]));
    const parked = unit(await network(), "qual-b");
    assert.deepEqual([parked.status, parked.intent], ["stopped", "stopped"]);
    assert.ok(!parked.hosts.includes("canton") && !parked.hosts.includes("splice"), "left out of the shared processes");
    await approveAndWait(await plan([{ op: "set-intent", id: "qual-b", intent: "running" }]));
    const back = unit(await network(), "qual-b");
    assert.equal(back.status, "running");
    assert.equal(back.participantId, before.participantId, "the same identity");
    assert.equal(back.instanceId, before.instanceId, "the same instance");
  });

  await t.test("the CLI routes refuse what the screen refuses, and change nothing when they do", async () => {
    const { specRevision } = await network();
    await assert.rejects(call(networkRoutes.addValidators, { body: { ids: "qual-a" } }), /invalid-request/);
    await assert.rejects(call(networkRoutes.parkUnit, { params: { id: sv.id } }), /invalid-request/);
    await assert.rejects(call(networkRoutes.removeUnit, { params: { id: "qual-nobody" } }), /not-found/);
    assert.equal((await network()).specRevision, specRevision, "the spec is unchanged");
  });

  await t.test("a removal is refused until approved by step, deletes what its plan names, and leaves a departed instance", async () => {
    const before = unit(await network(), "qual-c");
    const made = await plan([{ op: "remove-unit", id: "qual-c" }]);
    assert.deepEqual(made.removes, ["qual-c"]);
    const destructive = made.steps.filter((s) => s.class === "destructive");
    assert.ok(destructive.length > 0, "the removal is destructive");
    for (const step of destructive) {
      assert.equal(step.state, "awaiting-approval");
      assert.ok(step.loses && step.loses.length > 0, `step ${step.id} names what it deletes`);
    }
    // An approval that leaves out a waiting step is refused.
    const waiting = made.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id);
    if (waiting.length > 1) {
      await assert.rejects(call(coreRoutes.approvePlan, { params: { id: made.id }, body: { specRevision: made.specRevision, steps: waiting.slice(0, 1) } }));
    }
    await approveAndWait(made);
    const after = await network();
    assert.equal(
      after.units.find((u) => u.id === "qual-c"),
      undefined,
    );
    const departed = after.departed.find((d) => d.id === "qual-c" && d.instanceId === before.instanceId);
    assert.ok(departed, "qual-c is listed as departed");
    assert.equal(departed.participantId, before.participantId, "its participant id stays known");
  });

  await t.test("the remaining validators have logs, endpoints, and tokens", async () => {
    const after = await network();
    const environment = await call(coreRoutes.env);
    for (const id of ["qual-a", "qual-b"]) {
      assert.ok(unit(after, id).endpoints.length > 0, `${id} publishes endpoints`);
      assert.ok(environment.units.find((u) => u.id === id)?.adminToken, `env has a token for ${id}`);
      const lines = await call(coreRoutes.unitLogs, { params: { id } });
      assert.ok(Array.isArray(lines), `${id} has a log`);
    }
  });
});
