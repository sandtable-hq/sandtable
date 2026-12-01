// Taking a validator offline and bringing it online (PLAN.md section 6.7): planning, the engine, and
// status, with the testkit's in-memory Admin API behind the services' fake world.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readSpec } from "@sandtable/store";
import type { NetworkSnapshot, NetworkState, Plan, UnitSnapshot } from "@sandtable/model";
import { EventBus, NetworkController, PlanDecisionsSchema } from "../src/index.ts";
import { SPEC, World, harness, type Harness } from "./fakes.ts";

const open: Harness[] = [];
const networks: NetworkController[] = [];
after(async () => {
  for (const network of networks) await network.close();
  for (const item of open) await item.cleanup();
});

async function startedNetwork(world = new World()): Promise<{ h: Harness; network: NetworkController }> {
  const h = await harness(SPEC, world);
  open.push(h);
  const network = await NetworkController.open(h.ctx, new EventBus(), { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 });
  networks.push(network);
  const plan = await network.planFromSpec();
  const done = await approveAll(network, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  // The validators' participants, as the Admin API sees them: connected to the sv's synchronizer.
  h.world.participant("bank-a");
  h.world.participant("bank-b");
  return { h, network };
}

async function revision(h: Harness): Promise<string> {
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  return read.revision;
}

async function approveAll(network: NetworkController, plan: Plan): Promise<Plan> {
  await network.engine.idle();
  const current = network.plan(plan.id);
  const steps = current.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);
  if (steps.length > 0) await network.approve(plan.id, { specRevision: current.specRevision, steps });
  await network.engine.idle();
  return network.plan(plan.id);
}

async function setIntent(h: Harness, network: NetworkController, id: string, intent: "running" | "stopped" | "offline"): Promise<Plan> {
  return network.change({ baseRevision: await revision(h), changes: [{ op: "set-intent", id, intent }] });
}

function state(network: NetworkController): NetworkState {
  const value = network.engine.state;
  assert.ok(value !== null);
  return value;
}

function unitOf(snapshot: NetworkSnapshot, id: string): UnitSnapshot {
  const unit = snapshot.units.find((item) => item.id === id);
  assert.ok(unit, `${id} is in the snapshot`);
  return unit;
}

const linkOf = (snapshot: NetworkSnapshot, id: string): string | undefined => snapshot.links.find((link) => link.from === id)?.state;
const disconnects = (h: Harness, unit: string): number => h.world.admin.callLog().filter((call) => call === `${unit}/participant disconnect`).length;

test("taking a validator offline is one safe plan that restarts nothing: record the intent, then disconnect it", async () => {
  const { h, network } = await startedNetwork();
  const restarts = h.world.restarts;
  const plan = await setIntent(h, network, "bank-a", "offline");
  assert.equal(plan.title, "Take bank-a offline");
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.class]),
    [
      ["bank-a:intent", "safe"],
      ["bank-a:disconnect", "safe"],
    ],
  );
  assert.match(plan.steps[1]?.interrupts ?? "", /stops seeing and confirming transactions/);
  assert.equal(plan.restart, null);
  assert.deepEqual([plan.adds, plan.removes], [[], []]);
  assert.equal(plan.state, "running", "nothing waits for approval");

  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "done");
  assert.equal(h.world.restarts, restarts, "no restart");
  assert.equal(h.world.connected("bank-a"), false);
  assert.equal(h.world.connected("bank-b"), true, "the other validator is not touched");
  assert.equal(state(network).units["bank-a"]?.intent, "offline");
  assert.deepEqual(state(network).ready?.units, ["global", "bank-a", "bank-b"], "it stays in the running configuration");

  const snapshot = await network.snapshot();
  const bankA = unitOf(snapshot, "bank-a");
  assert.deepEqual([bankA.status, bankA.intent, bankA.statusDetail], ["stopped", "offline", "offline"]);
  assert.equal(linkOf(snapshot, "bank-a"), "disconnected", "its link comes from the Admin API's list");
  assert.equal(unitOf(snapshot, "bank-b").status, "running");
  assert.equal(linkOf(snapshot, "bank-b"), "connected");
});

test("bringing it online connects it again first, and only then records it as running; nothing restarts", async () => {
  const { h, network } = await startedNetwork();
  await network.engine.idle();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  const restarts = h.world.restarts;
  const plan = await setIntent(h, network, "bank-a", "running");
  assert.equal(plan.title, "Bring bank-a online");
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.class, step.title]),
    [
      ["bank-a:reconnect", "safe", "Connect bank-a again"],
      ["bank-a:intent", "safe", "Record that bank-a is online again"],
    ],
  );
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "done");
  assert.equal(h.world.restarts, restarts);
  assert.equal(h.world.connected("bank-a"), true);
  assert.equal(state(network).units["bank-a"]?.intent, "running");
  const snapshot = await network.snapshot();
  assert.equal(unitOf(snapshot, "bank-a").status, "running");
  assert.equal(linkOf(snapshot, "bank-a"), "connected");
});

test("a synchronizer that does not answer leaves the validator offline, with the action still there", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  h.world.admin.setSynchronizerReachable("global::1220aa", false);
  const plan = await setIntent(h, network, "bank-a", "running");
  await network.engine.idle();
  const failed = network.plan(plan.id);
  assert.equal(failed.state, "failed");
  assert.match(failed.steps.find((step) => step.id === "bank-a:reconnect")?.detail ?? "", /global did not answer/);
  assert.equal(state(network).units["bank-a"]?.intent, "offline", "not recorded as running");
  assert.equal(unitOf(await network.snapshot(), "bank-a").status, "stopped");

  h.world.admin.setSynchronizerReachable("global::1220aa", true);
  assert.equal((await approveAll(network, await setIntent(h, network, "bank-a", "running"))).state, "done");
  assert.equal(h.world.connected("bank-a"), true);
});

test("a plan that restarts the hosts disconnects an offline validator again after the restart", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  assert.equal(disconnects(h, "bank-a"), 1);

  const add = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "bank-c" }] });
  assert.equal(add.title, "Add bank-c", "disconnecting again is not part of what the plan is for");
  const ids = add.steps.map((step) => step.id);
  assert.ok(ids.indexOf("bank-a:disconnect") > ids.indexOf("apply/wait"), `disconnected after the restart: ${ids.join(", ")}`);
  assert.equal(add.steps.find((step) => step.id === "bank-a:disconnect")?.class, "safe");

  const restarts = h.world.restarts;
  assert.equal((await approveAll(network, add)).state, "done");
  assert.equal(h.world.restarts, restarts + 1);
  assert.equal(disconnects(h, "bank-a"), 2, "the restart connected it, and the plan disconnected it again");
  assert.equal(h.world.connected("bank-a"), false);
  assert.equal(h.world.connected("bank-b"), true);
  assert.ok(state(network).ready?.units.includes("bank-a"));
  assert.equal(unitOf(await network.snapshot(), "bank-a").status, "stopped");
});

test("after a crash, the plan that starts the hosts again disconnects an offline validator again", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  h.world.hostsRunning = false;
  h.world.hostsExitCode = 137;
  const plan = await network.supervise();
  assert.ok(plan !== null);
  assert.ok(plan.steps.some((step) => step.id === "bank-a:disconnect"));
  assert.ok(plan.steps.every((step) => step.class === "safe"));
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "done");
  assert.equal(h.world.connected("bank-a"), false);
  assert.equal(h.world.connected("bank-b"), true);
});

test("a rollback's restart is followed by disconnecting an offline validator again", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  h.world.breaking.add("bank-c");
  const add = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "bank-c" }] });
  const failed = await approveAll(network, add);
  assert.equal(failed.state, "failed");
  assert.match(failed.steps.find((step) => step.state === "failed")?.detail ?? "", /Rolled back/);
  assert.equal(h.world.connected("bank-a"), false, "disconnected again after the rollback's restart");
  assert.equal(disconnects(h, "bank-a"), 2);
});

test("a participant whose connections cannot be read: the step fails with why, and status and link are unknown, never offline by guess", async () => {
  const { h, network } = await startedNetwork();
  h.world.admin.setNodeStatus("bank-a", "participant", "down");
  const plan = await setIntent(h, network, "bank-a", "offline");
  await network.engine.idle();
  const failed = network.plan(plan.id);
  assert.equal(failed.state, "failed");
  assert.match(failed.steps.find((step) => step.id === "bank-a:disconnect")?.detail ?? "", /does not answer/);
  assert.equal(state(network).units["bank-a"]?.intent, "offline", "the intent is kept, so asking again retries");
  const snapshot = await network.snapshot();
  assert.equal(unitOf(snapshot, "bank-a").status, "unknown");
  assert.equal(linkOf(snapshot, "bank-a"), "unknown");

  h.world.admin.setNodeStatus("bank-a", "participant", "up");
  const again = await setIntent(h, network, "bank-a", "offline");
  assert.deepEqual(
    again.steps.map((step) => step.id),
    ["bank-a:disconnect"],
    "asked again, the intent is there already: only the disconnect runs",
  );
  assert.equal(again.title, "Take bank-a offline");
  await network.engine.idle();
  assert.equal(network.plan(again.id).state, "done");
  assert.equal(h.world.connected("bank-a"), false);
});

test("an offline validator that something connected again reads as running with why, and asking again disconnects it", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  await h.world.admin.api("bank-a").participant.reconnect("global");
  const snapshot = await network.snapshot();
  assert.deepEqual([unitOf(snapshot, "bank-a").status, unitOf(snapshot, "bank-a").statusDetail], ["running", "should be offline"]);
  assert.equal(linkOf(snapshot, "bank-a"), "connected");
  // A plan from the spec restarts nothing, so it does not touch it.
  assert.equal((await network.planFromSpec()).steps.length, 0);
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  assert.equal(h.world.connected("bank-a"), false);
});

test("the sv unit cannot be taken offline, and nothing changes when it is asked", async () => {
  const { h, network } = await startedNetwork();
  const before = await revision(h);
  await assert.rejects(setIntent(h, network, "global", "offline"), /"global" is the sv unit, which cannot be taken offline/);
  assert.equal(await revision(h), before);
  assert.equal(state(network).units["global"]?.intent, "running");
});

test("an offline validator can be parked, and comes back running with a restart, not a reconnect", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "offline"));
  const park = await setIntent(h, network, "bank-a", "stopped");
  assert.equal(park.title, "Park bank-a");
  assert.ok(!park.steps.some((step) => step.id.endsWith(":disconnect") || step.id.endsWith(":reconnect")));
  assert.equal((await approveAll(network, park)).state, "done");
  assert.deepEqual(state(network).ready?.units, ["global", "bank-b"]);
  const back = await setIntent(h, network, "bank-a", "running");
  assert.equal(back.title, "Bring back bank-a");
  assert.ok(!back.steps.some((step) => step.id.endsWith(":reconnect")));
  assert.equal((await approveAll(network, back)).state, "done");
  assert.equal(h.world.connected("bank-a"), true, "the restart connected it");
});

test("taking a parked validator offline brings it back into the hosts, then disconnects it", async () => {
  const { h, network } = await startedNetwork();
  await approveAll(network, await setIntent(h, network, "bank-a", "stopped"));
  const plan = await setIntent(h, network, "bank-a", "offline");
  const ids = plan.steps.map((step) => step.id);
  assert.ok(plan.restart !== null, "it rejoins the shared processes");
  assert.ok(ids.indexOf("bank-a:disconnect") > ids.indexOf("apply/wait"), ids.join(", "));
  assert.equal((await approveAll(network, plan)).state, "done");
  assert.ok(state(network).ready?.units.includes("bank-a"));
  assert.equal(h.world.connected("bank-a"), false);
});

test("without Admin API access, taking a validator offline fails and its status is unknown", async () => {
  const world = new World();
  world.noAdmin = true;
  const { h, network } = await startedNetwork(world);
  const plan = await setIntent(h, network, "bank-a", "offline");
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "failed");
  assert.equal(unitOf(await network.snapshot(), "bank-a").status, "unknown");
  assert.equal(linkOf(await network.snapshot(), "bank-a"), "unknown");
});

test("plans saved before units could be offline still load", () => {
  const decisions = PlanDecisionsSchema.parse({ network: null, creates: [], intents: [], rounds: [], removals: [], stop: false, seeds: [] });
  assert.deepEqual([decisions.offline, decisions.online], [[], []]);
});
