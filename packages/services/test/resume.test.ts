// Crashes in the middle of an operation (PLAN.md section 7.5, spike F15). Closing the controller
// abandons the running step the way a killed daemon would: the journal says it started and not that
// it finished. Opening a new controller on the same directory resumes.

import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { after, test } from "node:test";
import { readJournal, readSpec } from "@sandtable/store";
import type { Plan } from "@sandtable/model";
import { EventBus, NetworkController } from "../src/index.ts";
import { harness, type Harness } from "./fakes.ts";

const open: Harness[] = [];
const networks: NetworkController[] = [];
after(async () => {
  for (const network of networks) await network.close();
  for (const item of open) await item.cleanup();
});

async function openNetwork(h: Harness): Promise<NetworkController> {
  const network = await NetworkController.open(h.ctx, new EventBus(), { engine: { probeTimeoutMs: 2_000 } });
  networks.push(network);
  return network;
}

async function revision(h: Harness): Promise<string> {
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  return read.revision;
}

const waiting = (plan: Plan): string[] => plan.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);

async function approveAll(network: NetworkController, id: string): Promise<Plan> {
  await network.engine.idle();
  const plan = network.plan(id);
  if (waiting(plan).length > 0) await network.approve(id, { specRevision: plan.specRevision, steps: waiting(plan) });
  await network.engine.idle();
  return network.plan(id);
}

// A deadline in time, not a count of polls: with every test file running at once, a plan can take a
// few seconds to reach a step.
async function until(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check(), "timed out waiting");
}

async function running(): Promise<{ h: Harness; network: NetworkController }> {
  const h = await harness();
  open.push(h);
  const network = await openNetwork(h);
  const plan = await network.planFromSpec();
  assert.equal((await approveAll(network, plan.id)).state, "done");
  return { h, network };
}

test("a restart interrupted by a crash is probed again and finished", async () => {
  const { h, network } = await running();
  h.world.holdRestart = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state === "running");
  await network.close();
  // Compose was killed in the middle of recreating the hosts.
  h.world.holdRestart = null;
  h.world.hostsRunning = false;

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  const done = resumed.plan(plan.id);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.ok(resumed.engine.state?.units["issuer"]?.identity !== undefined);
  assert.deepEqual(resumed.engine.state?.ready?.units, ["global", "bank-a", "bank-b", "issuer"]);
  // One secret: the one issued before the crash was saved and reused.
  assert.equal(h.world.secretsIssued, 3);
  const journal = await readJournal(h.ctx.network.journal);
  const restarts = journal.entries.filter((entry) => entry.event === "step-started" && entry.stepId === "apply/restart");
  assert.equal(restarts.length, 2);
  assert.ok(h.logs.some((line) => line.includes(`resuming plan ${plan.id}`)));
  await resumed.close();
});

test("a step whose effect cannot be probed becomes uncertain and runs again only when approved", async () => {
  const { h, network } = await running();
  h.world.unprobeable.add("issuer");
  h.world.holdScript = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => network.plan(plan.id).steps.find((step) => step.id === "issuer:script")?.state === "running");
  await network.close();
  h.world.holdScript = null;

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  const uncertain = resumed.plan(plan.id);
  assert.equal(uncertain.state, "awaiting-approval");
  const step = uncertain.steps.find((item) => item.id === "issuer:script");
  assert.equal(step?.state, "uncertain");
  assert.match(step?.detail ?? "", /cannot tell whether it finished/);
  assert.equal(h.world.scriptRuns, 1, "never rerun by itself");

  const done = await approveAll(resumed, plan.id);
  assert.equal(done.state, "done");
  assert.equal(h.world.scriptRuns, 2);
  await resumed.close();
});

test("a plan waiting for approval survives a restart of the daemon", async () => {
  const { h, network } = await running();
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.close();
  // A torn line from the crash.
  await appendFile(h.ctx.network.journal, '{"at":"2026-');

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  assert.equal(resumed.plan(plan.id).state, "awaiting-approval");
  assert.equal((await approveAll(resumed, plan.id)).state, "done");
  await resumed.close();
});

test("a plan that had not committed is cancelled when the spec changed while the daemon was down", async () => {
  const { h, network } = await running();
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.close();
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  await h.writeSpec({ ...(read.raw as object), runtime: { portBase: 30000 } });

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  assert.equal(resumed.plan(plan.id).state, "cancelled");
  assert.ok(h.logs.some((line) => line.includes("another spec revision")));
  await resumed.close();
});

test("a crash during a rollback rolls back again on resume", async () => {
  const { h, network } = await running();
  const readyHash = network.engine.state?.ready?.configHash;
  h.world.breaking.add("broken");
  // The fourth restart is the rollback's: hold it.
  h.world.onRestart = async (count) => {
    if (count === 4) await new Promise(() => undefined);
  };
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "broken" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => h.world.restarts === 4);
  await network.close();
  h.world.onRestart = null;
  h.world.hostsRunning = false;

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  const failed = resumed.plan(plan.id);
  assert.equal(failed.state, "failed");
  assert.match(failed.steps.find((step) => step.id === "apply/wait")?.detail ?? "", /Rolled back/);
  assert.equal(h.world.hostsHash, readyHash);
  assert.ok(h.world.hostsRunning);
  assert.ok(resumed.engine.state?.units["broken"]?.condemned !== undefined);
  const journal = await readJournal(h.ctx.network.journal);
  assert.equal(journal.entries.filter((entry) => entry.event === "condemned").length, 1, "condemned once");
  assert.ok(journal.entries.some((entry) => entry.event === "rolled-back"));
  await resumed.close();
});

test("a removal interrupted after its unit was condemned is carried to completion", async () => {
  const { h, network } = await running();
  h.world.holdRestart = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "remove-unit", id: "bank-b" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state === "running");
  await network.close();
  h.world.holdRestart = null;
  // Even after a hand edit that puts the unit back, the condemned instance is not revived.
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const raw = read.raw as { units: unknown[] };
  await h.writeSpec({ ...raw, units: [...raw.units, { id: "bank-b", kind: "validator" }] });

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  assert.equal(resumed.plan(plan.id).state, "done");
  assert.equal(resumed.engine.state?.units["bank-b"], undefined);
  assert.ok(!h.world.databases.has("participant-bank-b"));
  // Putting it back makes a new instance, in a plan of its own.
  const readd = await resumed.planFromSpec();
  assert.deepEqual(readd.adds, ["bank-b"]);
  await resumed.close();
});

async function uncertainScript(): Promise<{ h: Harness; network: NetworkController; planId: string }> {
  const { h, network } = await running();
  h.world.unprobeable.add("issuer");
  h.world.holdScript = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => network.plan(plan.id).steps.find((step) => step.id === "issuer:script")?.state === "running");
  await network.close();
  h.world.holdScript = null;
  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  assert.equal(resumed.plan(plan.id).steps.find((step) => step.id === "issuer:script")?.state, "uncertain");
  return { h, network: resumed, planId: plan.id };
}

test("an uncertain step marked done is not run again, and the plan goes on", async () => {
  const { h, network, planId } = await uncertainScript();
  const plan = network.plan(planId);
  await assert.rejects(network.decide(planId, "issuer:identity", { specRevision: plan.specRevision, decision: "mark-done" }), /Only an uncertain step/);
  await assert.rejects(network.decide(planId, "issuer:nothing", { specRevision: plan.specRevision, decision: "mark-done" }), /has no step/);
  await network.decide(planId, "issuer:script", { specRevision: plan.specRevision, decision: "mark-done" });
  await network.engine.idle();
  const done = network.plan(planId);
  assert.equal(done.state, "done");
  assert.equal(done.steps.find((step) => step.id === "issuer:script")?.detail, "marked done by the user");
  assert.equal(h.world.scriptRuns, 1);
});

test("resetting an uncertain step's unit forgets its seed records and cancels the plan", async () => {
  const { network, planId } = await uncertainScript();
  const state = network.engine.state;
  assert.ok(state?.units["issuer"] !== undefined);
  state.units["issuer"].seed = { "party:x": { status: "uncertain", fingerprint: "f", at: "2026-11-30T10:00:00.000Z" } };
  const plan = network.plan(planId);
  const reset = await network.decide(planId, "issuer:script", { specRevision: plan.specRevision, decision: "reset" });
  assert.equal(reset.state, "cancelled");
  assert.deepEqual(network.engine.state?.units["issuer"]?.seed, {});
  assert.match(reset.steps.find((step) => step.id === "issuer:script")?.detail ?? "", /reset by the user/);
});

test("on resume, the round in progress probes its finished apply steps again", async () => {
  const { h, network } = await running();
  h.world.holdWait = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  void approveAll(network, plan.id).catch(() => undefined);
  await until(() => network.plan(plan.id).steps.find((step) => step.id === "apply/wait")?.state === "running");
  await network.close();
  // Docker restarted with the daemon: the restart the journal finished is undone.
  h.world.holdWait = null;
  h.world.hostsRunning = false;
  const restarts = h.world.restarts;

  const resumed = await openNetwork(h);
  await resumed.engine.idle();
  const done = resumed.plan(plan.id);
  assert.equal(done.state, "done", JSON.stringify(done.steps.filter((step) => step.state !== "done")));
  assert.equal(h.world.restarts, restarts + 1, "the restart was probed again and run again");
  assert.ok(h.world.hostsRunning);
});
