import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { readJournal, readSpec } from "@sandtable/store";
import type { NetworkSnapshot, NetworkState, Plan } from "@sandtable/model";
import { EventBus, NetworkController, ServiceError } from "../src/index.ts";
import { SPEC, harness, type Harness } from "./fakes.ts";

const open: Harness[] = [];
const networks: NetworkController[] = [];
after(async () => {
  for (const network of networks) await network.close();
  for (const item of open) await item.cleanup();
});

async function setup(spec: unknown = SPEC): Promise<{ h: Harness; network: NetworkController; bus: EventBus }> {
  const h = await harness(spec);
  open.push(h);
  const bus = new EventBus();
  const network = await NetworkController.open(h.ctx, bus, { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1, followIntervalMs: 20 });
  networks.push(network);
  return { h, network, bus };
}

async function waitUntil(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function revision(h: Harness): Promise<string> {
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  return read.revision;
}

const awaiting = (plan: Plan): string[] => plan.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);

async function approveAll(network: NetworkController, plan: Plan): Promise<Plan> {
  await network.engine.idle();
  const current = network.plan(plan.id);
  const steps = awaiting(current);
  if (steps.length > 0) await network.approve(plan.id, { specRevision: current.specRevision, steps });
  await network.engine.idle();
  return network.plan(plan.id);
}

function state(network: NetworkController): NetworkState {
  const value = network.engine.state;
  assert.ok(value !== null);
  return value;
}

async function startedNetwork(): Promise<{ h: Harness; network: NetworkController; bus: EventBus }> {
  const setupResult = await setup();
  const plan = await setupResult.network.planFromSpec();
  const done = await approveAll(setupResult.network, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  return setupResult;
}

test("a first start runs in two rounds: the SV, then the validators with their secrets", async () => {
  const { h, network } = await setup();
  const plan = await network.planFromSpec();
  assert.equal(plan.title, "Create network demo");
  assert.deepEqual(plan.adds, ["global", "bank-a", "bank-b"]);
  assert.deepEqual(
    plan.steps.map((step) => step.id),
    [
      "global:create",
      "apply-1/preflight",
      "apply-1/databases",
      "apply-1/restart",
      "apply-1/wait",
      "global:identity",
      "bank-a:create",
      "bank-b:create",
      "bank-a:onboarding-secret",
      "bank-b:onboarding-secret",
      "apply-2/preflight",
      "apply-2/databases",
      "apply-2/restart",
      "apply-2/wait",
      "bank-a:identity",
      "bank-b:identity",
    ],
  );
  // Starting from nothing interrupts nothing. The second round restarts the SV's hosts.
  assert.equal(plan.steps.find((step) => step.id === "apply-1/restart")?.class, "safe");
  assert.equal(plan.steps.find((step) => step.id === "apply-2/restart")?.class, "disruptive");
  assert.deepEqual(plan.restart, { hosts: ["canton", "splice"], expectedSeconds: 90, stepId: "apply-2/restart" });

  // Safe steps run until the restart that needs approval.
  await network.engine.idle();
  const waiting = network.plan(plan.id);
  assert.equal(waiting.state, "awaiting-approval");
  assert.deepEqual(awaiting(waiting), ["apply-2/restart"]);
  assert.equal(h.world.secretsIssued, 2, "secrets are issued once the SV runs");
  assert.deepEqual(state(network).ready?.units, ["global"]);

  const done = await approveAll(network, plan);
  assert.equal(done.state, "done");
  const final = state(network);
  assert.deepEqual(final.ready?.units, ["global", "bank-a", "bank-b"]);
  assert.equal(final.units["bank-a"]?.identity?.participantId, "bank-a::12206");
  assert.equal(final.units["bank-a"]?.block, 1);
  assert.equal(final.units["bank-b"]?.block, 2);
  assert.equal(final.appliedSpecRevision, await revision(h));
  assert.equal(h.world.restarts, 2);

  const lock = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as { portBlocks: Record<string, number> };
  assert.deepEqual(lock.portBlocks, { global: 0, "bank-a": 1, "bank-b": 2 });

  const journal = await readJournal(h.ctx.network.journal);
  const events = journal.entries.map((entry) => entry.event);
  assert.equal(events[0], "operation-started");
  assert.equal(events.at(-1), "operation-finished");
  assert.ok(events.includes("approved"));
  // Every step that started also finished.
  const started = journal.entries.filter((entry) => entry.event === "step-started").length;
  const finished = journal.entries.filter((entry) => entry.event === "step-finished").length;
  assert.equal(started, finished);
});

test("a lock written by v5 with app gateway ports is still read, and loses them when it is written next", async () => {
  const { h, network } = await setup(SPEC);
  await approveAll(network, await network.planFromSpec());
  const written = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as Record<string, unknown>;
  await writeFile(h.ctx.project.lock, JSON.stringify({ ...written, apps: { hello: { port: 20300 } } }));
  assert.deepEqual((await network.lock())?.apps, { hello: { port: 20300 } }, "an older lock is read as it is");
  await network.planFromSpec();
  const after = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as Record<string, unknown>;
  assert.equal("apps" in after, false);
  assert.deepEqual(after["portBlocks"], { global: 0, "bank-a": 1, "bank-b": 2 });
});

test("the same spec again changes nothing", async () => {
  const { h, network } = await startedNetwork();
  const plan = await network.planFromSpec();
  assert.equal(plan.state, "done");
  assert.equal(plan.title, "No changes");
  assert.deepEqual(plan.steps, []);
  assert.equal(h.world.restarts, 2);
});

test("adding a validator issues its secret, then waits for approval of the one restart", async () => {
  const { h, network } = await startedNetwork();
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  assert.equal(plan.title, "Add issuer");
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.class]),
    [
      ["issuer:create", "safe"],
      ["issuer:onboarding-secret", "safe"],
      ["apply/preflight", "safe"],
      ["apply/databases", "safe"],
      ["apply/restart", "disruptive"],
      ["apply/wait", "safe"],
      ["issuer:identity", "safe"],
    ],
  );
  assert.equal(plan.steps.find((step) => step.id === "apply/restart")?.interrupts, "Every node restarts");
  assert.ok(plan.memory !== null && plan.memory.afterMiB > plan.memory.beforeMiB);

  // The spec on disk now names the new validator.
  const written = await readSpec(h.ctx.project.spec);
  assert.ok(written.ok && written.spec.units.some((unit) => unit.id === "issuer"));

  await network.engine.idle();
  assert.equal(h.world.secretsIssued, 3);
  assert.equal(h.world.restarts, 2, "nothing restarts before approval");
  const done = await approveAll(network, plan);
  assert.equal(done.state, "done");
  assert.equal(h.world.restarts, 3);
  assert.equal(state(network).units["issuer"]?.block, 3);
});

test("parking keeps the unit's data, and bringing it back keeps its identity", async () => {
  const { h, network } = await startedNetwork();
  const before = structuredClone(state(network).units["bank-b"]);
  const park = await network.change({ baseRevision: await revision(h), changes: [{ op: "set-intent", id: "bank-b", intent: "stopped" }] });
  assert.equal(park.title, "Park bank-b");
  assert.equal(park.steps[0]?.id, "bank-b:intent");
  assert.equal(park.steps[0]?.class, "disruptive");
  assert.match(park.steps[0]?.interrupts ?? "", /databases, onboarding secret, and port block are kept/);
  assert.equal((await approveAll(network, park)).state, "done");
  assert.deepEqual(state(network).ready?.units, ["global", "bank-a"]);
  assert.equal(state(network).units["bank-b"]?.intent, "stopped");
  assert.ok(h.world.databases.has("participant-bank-b"));

  const snapshot = await network.snapshot();
  assert.equal(snapshot.units.find((unit) => unit.id === "bank-b")?.status, "stopped");

  const back = await network.change({ baseRevision: await revision(h), changes: [{ op: "set-intent", id: "bank-b", intent: "running" }] });
  assert.equal(back.title, "Bring back bank-b");
  assert.equal((await approveAll(network, back)).state, "done");
  const after = state(network).units["bank-b"];
  assert.equal(after?.instanceId, before?.instanceId);
  assert.deepEqual(after?.identity, before?.identity);
  assert.deepEqual(after?.onboardingSecret, before?.onboardingSecret);
  assert.equal(h.world.secretsIssued, 2, "no new secret");
});

test("removing a validator waits for approval, condemns it, drops its data, and keeps it as departed", async () => {
  const { h, network } = await startedNetwork();
  const instance = state(network).units["bank-b"]?.instanceId;
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "remove-unit", id: "bank-b" }] });
  assert.equal(plan.title, "Remove bank-b");
  assert.deepEqual(plan.removes, ["bank-b"]);
  assert.equal(plan.steps[0]?.id, "bank-b:condemn");
  assert.equal(plan.steps[0]?.class, "destructive");
  assert.match(plan.steps[0]?.loses ?? "", /databases/);

  // Nothing happens until it is approved.
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "awaiting-approval");
  assert.ok(h.world.databases.has("participant-bank-b"));
  assert.equal(state(network).units["bank-b"]?.condemned, undefined);

  const done = await approveAll(network, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.ok(!(await readFile(h.ctx.network.plans, "utf8")).includes("secret-"), "plans.json holds no onboarding secret");
  assert.equal(state(network).units["bank-b"], undefined);
  assert.ok(!h.world.databases.has("participant-bank-b"));
  assert.deepEqual(state(network).ready?.units, ["global", "bank-a"]);
  assert.deepEqual(
    state(network).departed.map((unit) => [unit.id, unit.instanceId, unit.participantId]),
    [["bank-b", instance, "bank-b::12206"]],
  );
  const journal = await readJournal(h.ctx.network.journal);
  assert.ok(journal.entries.some((entry) => entry.event === "condemned" && entry.unit === "bank-b" && entry.reason === "removal"));
  const lock = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as { portBlocks: Record<string, number> };
  assert.deepEqual(lock.portBlocks, { global: 0, "bank-a": 1 });

  // A removed unit is listed only as departed.
  const snapshot = await network.snapshot();
  assert.deepEqual(
    snapshot.units.map((unit) => unit.id),
    ["global", "bank-a"],
  );
  assert.deepEqual(
    snapshot.departed.map((unit) => unit.id),
    ["bank-b"],
  );

  // Adding the same id again creates a new instance.
  const again = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "bank-b" }] });
  assert.equal((await approveAll(network, again)).state, "done");
  const readded = state(network).units["bank-b"];
  assert.ok(readded !== undefined && readded.instanceId !== instance);
  const listed = await network.snapshot();
  assert.equal(listed.units.find((unit) => unit.id === "bank-b")?.instanceId, readded.instanceId);
  assert.equal(listed.departed.length, 1);
});

test("cancelling a removal puts the unit and its seed entries back into the spec", async () => {
  const { h, network } = await startedNetwork();
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  await h.writeSpec({
    ...(read.raw as object),
    seed: {
      parties: [
        { alias: "bob", on: "bank-b" },
        { alias: "ann", on: "bank-a" },
      ],
    },
  });
  assert.equal((await approveAll(network, await network.planFromSpec())).state, "done");
  const before = await readSpec(h.ctx.project.spec);
  assert.ok(before.ok);

  const plan = await network.change({ baseRevision: before.revision, changes: [{ op: "remove-unit", id: "bank-b" }] });
  const removed = await readSpec(h.ctx.project.spec);
  assert.ok(removed.ok && !removed.spec.units.some((unit) => unit.id === "bank-b"));
  assert.deepEqual(
    removed.spec.seed.parties.map((party) => party.alias),
    ["ann"],
  );
  await network.engine.idle();
  assert.equal((await network.cancel(plan.id)).state, "cancelled");

  const restored = await readSpec(h.ctx.project.spec);
  assert.ok(restored.ok);
  assert.equal(restored.revision, before.revision, "the spec is as it was before the removal");
  assert.ok(h.world.databases.has("participant-bank-b"));
  assert.deepEqual((await network.planFromSpec()).steps, [], "nothing is left to do");
});

test("a removal that has condemned its unit cannot be cancelled", async () => {
  const { h, network } = await startedNetwork();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "remove-unit", id: "bank-b" }] });
  await network.engine.idle();
  await network.approve(plan.id, { specRevision: plan.specRevision, steps: awaiting(network.plan(plan.id)) });
  while (network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  await assert.rejects(network.cancel(plan.id), (error: unknown) => error instanceof ServiceError && error.code === "busy");
  release();
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "done");
});

test("a failed apply condemns the joining validator and restores the configuration that last became ready", async () => {
  const { h, network } = await startedNetwork();
  const readyBefore = structuredClone(state(network).ready);
  h.world.breaking.add("broken");
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "broken" }] });
  const done = await approveAll(network, plan);
  assert.equal(done.state, "failed");
  const failed = done.steps.find((step) => step.state === "failed");
  assert.equal(failed?.id, "apply/wait");
  assert.match(failed?.detail ?? "", /Rolled back to configuration/);
  assert.match(failed?.detail ?? "", /broken was condemned/);
  assert.equal(done.steps.find((step) => step.id === "broken:identity")?.state, "cancelled");

  assert.ok(state(network).units["broken"]?.condemned !== undefined);
  assert.deepEqual(state(network).ready, readyBefore);
  assert.equal(h.world.hostsHash, readyBefore?.configHash);
  assert.ok(h.world.hostsRunning);
  const journal = await readJournal(h.ctx.network.journal);
  assert.ok(journal.entries.some((entry) => entry.event === "rolled-back" && entry.toConfigHash === readyBefore?.configHash));
  assert.ok(journal.entries.some((entry) => entry.event === "condemned" && entry.unit === "broken" && entry.reason === "rollback"));

  const snapshot = await network.snapshot();
  assert.equal(snapshot.units.find((unit) => unit.id === "broken")?.status, "failed");
  assert.equal(snapshot.units.find((unit) => unit.id === "bank-a")?.status, "running");

  // Its data goes only with an approved removal; then the id can join again as a new instance.
  const cleanup = await network.planFromSpec();
  assert.equal(cleanup.steps[0]?.id, "broken:condemn");
  assert.deepEqual(cleanup.adds, []);
  h.world.breaking.delete("broken");
  assert.equal((await approveAll(network, cleanup)).state, "done");
  assert.equal(state(network).units["broken"], undefined);
  const readd = await network.planFromSpec();
  assert.deepEqual(readd.adds, ["broken"]);
  assert.equal((await approveAll(network, readd)).state, "done");
});

test("a refused pre-flight condemns no one: nothing was restarted", async () => {
  const { h, network } = await startedNetwork();
  h.world.refusePreflight = "about 9000 MiB needed, 7000 MiB available";
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  const done = await approveAll(network, plan);
  assert.equal(done.state, "failed");
  const failed = done.steps.find((step) => step.state === "failed");
  assert.equal(failed?.id, "apply/preflight");
  assert.match(failed?.detail ?? "", /pre-flight refused.*nothing was rolled back, and no unit was condemned/);
  assert.equal(network.engine.state?.units["issuer"]?.condemned, undefined);
  assert.equal(h.world.restarts, 2, "the hosts were left alone");

  // Once there is memory, the same id joins: no removal needed.
  h.world.refusePreflight = null;
  assert.equal((await approveAll(network, await network.planFromSpec())).state, "done");
  assert.ok(network.engine.state?.units["issuer"]?.identity !== undefined);
});

test("hosts stopped from outside while a change waits for them condemn no one", async () => {
  const { h, network } = await startedNetwork();
  let release!: () => void;
  h.world.holdWait = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  const approving = approveAll(network, plan);
  while (network.plan(plan.id).steps.find((step) => step.id === "apply/wait")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  // Docker restarts: every container stops, the JVMs exiting with 143 and Postgres with 0.
  h.world.hostsRunning = false;
  h.world.allStopped = true;
  h.world.hostsExitCode = 143;
  h.world.holdWait = null;
  release();
  const done = await approving;
  assert.equal(done.state, "failed");
  assert.match(done.steps.find((step) => step.id === "apply/wait")?.detail ?? "", /stopped from outside/);
  assert.equal(network.engine.state?.units["issuer"]?.condemned, undefined);
  assert.equal(h.world.restarts, 3, "no rollback restart either");
});

test("no plan is made while Docker cannot say whether the hosts run", async () => {
  const { h, network } = await startedNetwork();
  const before = await readFile(h.ctx.project.spec, "utf8");
  h.world.dockerDown = true;
  await assert.rejects(
    network.change({ baseRevision: await revision(h), changes: [{ op: "set-intent", id: "bank-b", intent: "stopped" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "node-unreachable",
  );
  await assert.rejects(
    network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "node-unreachable",
  );
  await assert.rejects(network.planFromSpec(), (error: unknown) => error instanceof ServiceError && error.code === "node-unreachable");
  assert.equal(network.engine.state?.units["bank-b"]?.intent, "running");
  assert.equal(await readFile(h.ctx.project.spec, "utf8"), before, "a refused change leaves the spec alone");
  assert.equal(h.world.restarts, 2);
});

test("approvals name exactly the steps and the spec revision", async () => {
  const { h, network } = await startedNetwork();
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  const reject = (code: string) => (error: unknown) => error instanceof ServiceError && error.code === code;
  await assert.rejects(network.approve(plan.id, { specRevision: "0".repeat(64), steps: ["apply/restart"] }), reject("stale-revision"));
  await assert.rejects(network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/nothing"] }), reject("invalid-request"));
  await assert.rejects(network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/wait"] }), reject("invalid-request"));
  await assert.rejects(network.approve("plan-404", { specRevision: plan.specRevision, steps: ["apply/restart"] }), reject("not-found"));

  // A spec that does not parse has no revision: nothing is approved against it.
  const text = await readFile(h.ctx.project.spec, "utf8");
  await writeFile(h.ctx.project.spec, "{ half an edit");
  await assert.rejects(network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] }), reject("invalid-spec"));
  await writeFile(h.ctx.project.spec, text);

  // A hand edit makes a new revision, which cancels approvals that have not started.
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  await h.writeSpec({ ...(read.raw as object), runtime: { portBase: 30000 } });
  await assert.rejects(network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] }), reject("stale-revision"));
});

test("a change made against an old revision is refused and leaves the spec alone", async () => {
  const { h, network } = await startedNetwork();
  const before = await readFile(h.ctx.project.spec, "utf8");
  await assert.rejects(
    network.change({ baseRevision: "f".repeat(64), changes: [{ op: "add-validator", id: "issuer" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "stale-revision",
  );
  await assert.rejects(
    network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "app-user" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "invalid-spec" && Array.isArray(error.details),
  );
  assert.equal(await readFile(h.ctx.project.spec, "utf8"), before);
});

test("a new change replaces a plan that waits for approval, and carries its run intents", async () => {
  const { h, network } = await startedNetwork();
  const park = await network.change({ baseRevision: await revision(h), changes: [{ op: "set-intent", id: "bank-b", intent: "stopped" }] });
  await network.engine.idle();
  const add = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  assert.equal(network.plan(park.id).state, "cancelled");
  assert.equal(add.title, "Add issuer. Park bank-b");
  const done = await approveAll(network, add);
  assert.equal(done.state, "done");
  assert.deepEqual(state(network).ready?.units, ["global", "bank-a", "issuer"]);
  assert.equal(h.world.restarts, 3, "one restart for both changes");
});

test("a change is refused while a disruptive step runs", async () => {
  const { h, network } = await startedNetwork();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] });
  while (network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  const snapshot = await network.snapshot();
  assert.equal(snapshot.units.find((unit) => unit.id === "bank-a")?.activity, "restarting");
  assert.equal(snapshot.units.find((unit) => unit.id === "issuer")?.status, "joining");
  await assert.rejects(
    network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "other" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "busy",
  );
  release();
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "done");
});

test("cancel aborts the running step and stops the plan", async () => {
  const { h, network } = await startedNetwork();
  h.world.unprobeable.add("issuer");
  h.world.holdScript = new Promise(() => undefined);
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] });
  while (network.plan(plan.id).steps.find((step) => step.id === "issuer:script")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  const cancelled = await network.cancel(plan.id);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.steps.find((step) => step.id === "issuer:script")?.state, "cancelled");
  const journal = await readJournal(h.ctx.network.journal);
  assert.deepEqual(journal.entries.at(-1), {
    at: journal.entries.at(-1)?.at,
    operationId: journal.entries.at(-1)?.operationId,
    event: "operation-finished",
    state: "cancelled",
  });
});

test("cancel during a restart of the hosts lets the restart finish, then stops the plan", async () => {
  const { h, network } = await startedNetwork();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] });
  while (network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  const asked = await network.cancel(plan.id);
  assert.equal(asked.state, "running", "the restart is not aborted halfway");
  assert.match(asked.steps.find((step) => step.id === "apply/restart")?.detail ?? "", /restart of the hosts is finished first/);
  release();
  await network.engine.idle();
  const after = network.plan(plan.id);
  assert.equal(after.state, "cancelled");
  assert.equal(after.steps.find((step) => step.id === "apply/restart")?.state, "done");
  assert.equal(after.steps.find((step) => step.id === "issuer:identity")?.state, "cancelled");
  assert.ok(h.world.hostsRunning);
});

test("a plan that deletes data is approved as a whole, up to its last destructive step", async () => {
  const { h, network } = await startedNetwork();
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "remove-unit", id: "bank-b" }] });
  await network.engine.idle();
  await assert.rejects(
    network.approve(plan.id, { specRevision: plan.specRevision, steps: ["bank-b:condemn"] }),
    (error: unknown) =>
      error instanceof ServiceError && error.code === "invalid-request" && /Missing: apply\/restart, bank-b:drop-databases/.test(error.message),
  );
  assert.equal(network.engine.state?.units["bank-b"]?.condemned, undefined, "nothing ran");
  assert.equal((await approveAll(network, plan)).state, "done");
});

test("stopping the network goes ahead of a plan in progress", async () => {
  const { h, network } = await startedNetwork();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  await network.engine.idle();
  await network.approve(plan.id, { specRevision: plan.specRevision, steps: ["apply/restart"] });
  while (network.plan(plan.id).steps.find((step) => step.id === "apply/restart")?.state !== "running") await new Promise((resolve) => setTimeout(resolve, 5));
  const stopping = network.change({
    baseRevision: await revision(h),
    changes: ["global", "bank-a", "bank-b", "issuer"].map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
  });
  release();
  const down = await stopping;
  assert.equal(network.plan(plan.id).state, "cancelled");
  assert.equal((await approveAll(network, down)).state, "done");
  assert.equal(h.world.hostsRunning, false);
});

test("destroying the network waits for its approval, deletes containers and volumes, and forgets the network", async () => {
  const { h, network } = await startedNetwork();
  const instance = state(network).instanceId;
  // Every container proves it is this network's, by its instance id.
  h.world.containerLabels = { "sandtable.instance": instance };
  const plan = await network.destroy();
  assert.equal(plan.title, "Destroy the network");
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.class, step.state]),
    [["network/destroy", "destructive", "awaiting-approval"]],
  );
  assert.match(plan.steps[0]?.loses ?? "", /ledger data, parties, users, and keys.*The spec, sandtable\.lock\.json, and your DARs are kept/);
  // Nothing is deleted before the approval.
  await network.engine.idle();
  assert.deepEqual(h.world.downs, []);
  const done = await approveAll(network, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.deepEqual(h.world.downs, [true]);
  assert.equal(h.world.hostsRunning, false);
  // Forgotten, on disk too: the next plan creates a new network, with a new instance id.
  assert.equal(network.engine.state, null);
  await assert.rejects(readFile(h.ctx.network.state, "utf8"), { code: "ENOENT" });
  const again = await network.planFromSpec();
  assert.equal(again.title, "Create network demo");
  const created = await approveAll(network, again);
  assert.equal(created.state, "done", JSON.stringify(created.steps));
  assert.notEqual(state(network).instanceId, instance);
});

test("destroying refuses a network that does not exist, and deletes nothing of another network's", async () => {
  const { h, network } = await setup();
  await assert.rejects(network.destroy(), /has not been created, or was destroyed already.*sandtable list/);
  const started = await network.planFromSpec();
  assert.equal((await approveAll(network, started)).state, "done");
  // The project holds a container of another checkout of the same spec.
  h.world.discovered = [
    {
      project: "st-demo",
      containers: [
        {
          name: "st-demo-canton",
          service: "canton",
          id: "other",
          state: "running",
          exitCode: 0,
          startedAt: "2026-11-30T10:00:00Z",
          health: null,
          labels: { "sandtable.instance": "net-other", "sandtable.dir": "/elsewhere/.sandtable/demo" },
        },
      ],
      networks: [],
      volumes: ["st-demo_postgres"],
    },
  ];
  const plan = await network.destroy();
  const failed = await approveAll(network, plan);
  assert.equal(failed.state, "failed");
  assert.match(
    failed.steps[0]?.detail ?? "",
    /nothing was deleted: Compose project st-demo holds containers of another network \(\/elsewhere\/\.sandtable\/demo\)/,
  );
  assert.deepEqual(h.world.downs, []);
  assert.ok(network.engine.state !== null);
});

test("destroying needs positive proof: unlabeled containers and volumes no container vouches for delete nothing", async () => {
  const { h, network } = await startedNetwork();
  const instance = state(network).instanceId;
  // Containers with no Sandtable label may be another tool's.
  const unlabeled = await approveAll(network, await network.destroy());
  assert.equal(unlabeled.state, "failed");
  assert.match(
    unlabeled.steps[0]?.detail ?? "",
    /holds containers that Sandtable did not label as any network's: st-demo-canton, st-demo-splice, st-demo-postgres\. They may be another tool's, so nothing is deleted/,
  );
  assert.deepEqual(h.world.downs, []);

  // Volumes and a Docker network with no container left to vouch for them.
  h.world.discovered = [{ project: "st-demo", containers: [], networks: ["st-demo"], volumes: ["st-demo_postgres"] }];
  const loose = await approveAll(network, await network.destroy());
  assert.equal(loose.state, "failed");
  assert.match(loose.steps[0]?.detail ?? "", /has no container left to prove that st-demo_postgres, st-demo are this network's, so nothing is deleted/);
  assert.deepEqual(h.world.downs, []);

  // The same, after this destroy proved them before a crash: it finishes.
  await writeFile(join(h.ctx.network.dir, "destroying.json"), JSON.stringify({ instanceId: instance, projects: ["st-demo"] }));
  const resumed = await approveAll(network, await network.destroy());
  assert.equal(resumed.state, "done", JSON.stringify(resumed.steps));
  assert.deepEqual(h.world.downs, [true]);
  assert.equal(network.engine.state, null);
});

test("a proof of another instance, or of other projects, proves nothing", async () => {
  const { h, network } = await startedNetwork();
  h.world.discovered = [{ project: "st-demo", containers: [], networks: [], volumes: ["st-demo_postgres"] }];
  for (const proof of [
    { instanceId: "net-other", projects: ["st-demo"] },
    { instanceId: state(network).instanceId, projects: ["st-elsewhere"] },
  ]) {
    await writeFile(join(h.ctx.network.dir, "destroying.json"), JSON.stringify(proof));
    const refused = await approveAll(network, await network.destroy());
    assert.equal(refused.state, "failed", JSON.stringify(proof));
  }
  assert.deepEqual(h.world.downs, []);
});

test("a step that passes its deadline fails", async () => {
  const { h, network } = await startedNetwork();
  h.world.holdRestart = new Promise(() => undefined);
  const layout = h.ctx.layout;
  const apply = layout.apply.bind(layout);
  layout.apply = () => apply().map((step) => (step.id === "restart" ? { ...step, deadlineMs: 50 } : step));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  const done = await approveAll(network, plan);
  assert.equal(done.state, "failed");
  assert.match(done.steps.find((step) => step.id === "apply/restart")?.detail ?? "", /did not finish within 0 seconds/);
});

test("stopping the network records the intents and stops the hosts; up starts them again", async () => {
  const { h, network } = await startedNetwork();
  const ids = ["global", "bank-a", "bank-b"];
  const down = await network.change({
    baseRevision: await revision(h),
    changes: ids.map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
  });
  assert.equal(down.title, "Stop the network. Park bank-a, bank-b");
  assert.deepEqual(
    down.steps.map((step) => [step.id, step.class]),
    [
      ["global:intent", "disruptive"],
      ["bank-a:intent", "disruptive"],
      ["bank-b:intent", "disruptive"],
      ["network/stop", "disruptive"],
    ],
  );
  const downDone = await approveAll(network, down);
  assert.equal(downDone.state, "done", JSON.stringify(downDone.steps));
  assert.equal(h.world.hostsRunning, false);
  assert.equal(h.world.stops, 1);
  const stopped = await network.snapshot();
  assert.ok(stopped.units.every((unit) => unit.status === "stopped"));
  assert.ok(stopped.hosts.filter((host) => host.name !== "postgres").every((host) => host.status === "stopped"));

  const up = await network.change({
    baseRevision: await revision(h),
    changes: ids.map((id) => ({ op: "set-intent" as const, id, intent: "running" as const })),
  });
  assert.equal(up.title, "Start the network. Bring back bank-a, bank-b");
  // The configuration is the same as before the stop: starting it interrupts nothing.
  assert.ok(
    up.steps.every((step) => step.class === "safe"),
    JSON.stringify(up.steps),
  );
  await network.engine.idle();
  assert.equal(network.plan(up.id).state, "done");
  assert.ok(h.world.hostsRunning);
});

test("stopping the network while a first start starts the hosts waits for them, then stops them, though nothing became ready", async () => {
  const { h, network } = await setup();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const start = await network.planFromSpec();
  await waitUntil(() => network.plan(start.id).steps.find((step) => step.id === "apply-1/restart")?.state === "running");

  // As `sandtable down` asks: every unit in the spec, the validators not created yet included.
  const stopping = network.change({
    baseRevision: await revision(h),
    changes: ["global", "bank-a", "bank-b"].map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
  });
  release();
  const down = await stopping;
  const cancelled = network.plan(start.id);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.steps.find((step) => step.id === "apply-1/restart")?.state, "done", "the start of the hosts was not aborted halfway");
  assert.equal(state(network).ready, null, "nothing became ready");
  assert.deepEqual(Object.keys(state(network).units), ["global"], "the validators were never created");
  assert.ok(h.world.hostsRunning, "the first start left the hosts running");

  assert.equal(down.title, "Stop the network");
  assert.deepEqual(
    down.steps.map((step) => [step.id, step.class]),
    [
      ["global:intent", "disruptive"],
      ["network/stop", "disruptive"],
    ],
  );
  const done = await approveAll(network, down);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.equal(h.world.hostsRunning, false);
  assert.equal(h.world.stops, 1);

  const stopped = await network.snapshot();
  assert.deepEqual(
    stopped.hosts.map((host) => [host.name, host.status]),
    [
      ["canton", "stopped"],
      ["splice", "stopped"],
      ["postgres", "stopped"],
    ],
  );
  const sv = stopped.units.find((unit) => unit.id === "global");
  assert.deepEqual([sv?.status, sv?.statusDetail], ["stopped", "the network is stopped"]);
  assert.ok(stopped.units.filter((unit) => unit.id !== "global").every((unit) => unit.status === "absent"));

  // Nothing runs any more: the same stop again has nothing to do.
  const stopAll = async (): Promise<Plan> =>
    network.change({
      baseRevision: await revision(h),
      changes: ["global", "bank-a", "bank-b"].map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
    });
  assert.deepEqual((await stopAll()).steps, []);

  // Started again from outside, with still nothing ready: stray, and the same stop stops them.
  h.world.hostsRunning = true;
  h.world.allStopped = false;
  assert.ok((await network.snapshot()).hosts.every((host) => host.status === "stray"));
  const stray = await stopAll();
  assert.deepEqual(
    stray.steps.map((step) => step.id),
    ["network/stop"],
  );
  assert.equal((await approveAll(network, stray)).state, "done");
  assert.equal(h.world.stops, 2);
  assert.ok((await network.snapshot()).hosts.every((host) => host.status === "stopped"));
});

test("hosts that run while the network is stopped are stray, and the next plan offers to stop them", async () => {
  const { h, network } = await startedNetwork();
  const ids = ["global", "bank-a", "bank-b"];
  const stopAll = async (): Promise<Plan> =>
    network.change({ baseRevision: await revision(h), changes: ids.map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })) });
  assert.equal((await approveAll(network, await stopAll())).state, "done");
  assert.equal(h.world.stops, 1);

  // Something other than Sandtable starts the containers again.
  h.world.hostsRunning = true;
  h.world.allStopped = false;
  const stray = await network.snapshot();
  assert.ok(
    stray.hosts.every((host) => host.status === "stray"),
    JSON.stringify(stray.hosts),
  );

  // A plan from the spec, or the same stop again, stops them: the intent is unchanged.
  const fromSpec = await network.planFromSpec();
  assert.equal(fromSpec.title, "Stop the network");
  assert.deepEqual(
    fromSpec.steps.map((step) => [step.id, step.class, step.state]),
    [["network/stop", "disruptive", "awaiting-approval"]],
  );
  const down = await stopAll();
  assert.equal(network.plan(fromSpec.id).state, "cancelled", "the new stop replaced the one waiting for approval");
  assert.deepEqual(
    down.steps.map((step) => step.id),
    ["network/stop"],
  );
  assert.equal((await approveAll(network, down)).state, "done");
  assert.equal(h.world.stops, 2);
  assert.ok((await network.snapshot()).hosts.every((host) => host.status === "stopped"));
  assert.deepEqual((await stopAll()).steps, []);
});

test("Postgres left running alone while the network is stopped is stopped too", async () => {
  const { h, network } = await startedNetwork();
  // Canton and Splice exited, Postgres still runs: not every host runs, yet something does.
  h.world.hostsRunning = false;
  h.world.hostsExitCode = 143;
  const down = await network.change({
    baseRevision: await revision(h),
    changes: ["global", "bank-a", "bank-b"].map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
  });
  assert.ok(
    down.steps.some((step) => step.id === "network/stop"),
    JSON.stringify(down.steps),
  );
  assert.equal((await approveAll(network, down)).state, "done");
  assert.equal(h.world.allStopped, true);
});

test("a change that does not stop the network is refused while a first start starts the hosts, and leaves that start alone", async () => {
  const { h, network } = await setup();
  let release!: () => void;
  h.world.holdRestart = new Promise((resolve) => (release = resolve));
  const start = await network.planFromSpec();
  await waitUntil(() => network.plan(start.id).steps.find((step) => step.id === "apply-1/restart")?.state === "running");
  await assert.rejects(
    network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] }),
    (error: unknown) => error instanceof ServiceError && error.code === "busy" && /starting the shared processes/.test(error.message),
  );
  assert.equal(network.plan(start.id).steps.find((step) => step.id === "apply-1/restart")?.detail, null, "no cancel was asked for");
  release();
  const done = await approveAll(network, start);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
});

test("a hand-edited spec does nothing until a plan is asked for", async () => {
  const { h, network } = await startedNetwork();
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const raw = read.raw as { validators: unknown[] };
  await h.writeSpec({ ...raw, validators: [...raw.validators, { id: "issuer" }] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.world.secretsIssued, 2);
  const snapshot = await network.snapshot();
  assert.equal(snapshot.units.find((unit) => unit.id === "issuer")?.status, "absent");
  assert.notEqual(snapshot.specRevision, snapshot.appliedSpecRevision);
});

test("an orphan keeps running until its removal is approved", async () => {
  const { h, network } = await startedNetwork();
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const raw = read.raw as { validators: { id: string }[] };
  await h.writeSpec({ ...raw, validators: raw.validators.filter((unit) => unit.id !== "bank-b") });
  const snapshot = await network.snapshot();
  const orphan = snapshot.units.find((unit) => unit.id === "bank-b");
  assert.equal(orphan?.status, "orphaned");
  assert.equal(orphan?.inSpec, false);
  const plan = await network.planFromSpec();
  assert.deepEqual(plan.removes, ["bank-b"]);
  await network.engine.idle();
  assert.equal(network.plan(plan.id).state, "awaiting-approval");
  assert.ok(h.world.included.includes("bank-b"));
});

test("status never reports absent for what Docker cannot be asked about", async () => {
  const { h, network } = await startedNetwork();
  const running = await network.snapshot();
  assert.ok(
    running.units.every((unit) => unit.status === "running"),
    JSON.stringify(running.units),
  );
  assert.ok(running.hosts.every((host) => host.status === "running"));
  assert.deepEqual(
    running.links.map((link) => [link.from, link.to, link.state]),
    [
      ["bank-a", "global", "connected"],
      ["bank-b", "global", "connected"],
    ],
  );
  assert.equal(running.units.find((unit) => unit.id === "bank-a")?.portBase, 20100);
  assert.deepEqual(running.units.find((unit) => unit.id === "bank-a")?.endpoints[0], {
    name: "json-api",
    address: "http://127.0.0.1:20175",
    protocol: "http",
    auth: "token",
  });
  assert.equal(running.memory?.dockerMiB, 7833);

  // Memory that cannot be read is unknown, not 0.
  h.world.statsDown = true;
  const noStats = await network.snapshot();
  assert.equal(noStats.memory, null);
  assert.ok(noStats.hosts.every((host) => host.memoryMiB === null && host.status === "running"));
  h.world.statsDown = false;

  // Docker answers, but could not measure the containers: each host's memory and the total are
  // unknown, not 0 and not a smaller sum.
  h.world.unmeasured = true;
  const unmeasured = await network.snapshot();
  assert.equal(unmeasured.memory, null);
  assert.ok(unmeasured.hosts.every((host) => host.memoryMiB === null && host.limitMiB === null && host.status === "running"));
  h.world.unmeasured = false;

  h.world.dockerDown = true;
  const blind = await network.snapshot();
  assert.ok(blind.hosts.every((host) => host.status === "unknown"));
  assert.ok(blind.units.every((unit) => unit.status === "unknown"));
  assert.ok(blind.links.every((link) => link.state === "unknown"));

  // A crash: Docker answers, the hosts are gone, intent is still running.
  h.world.dockerDown = false;
  h.world.hostsRunning = false;
  const crashed = await network.snapshot();
  assert.equal(crashed.hosts.find((host) => host.name === "canton")?.status, "interrupted");
  assert.equal(crashed.units.find((unit) => unit.id === "bank-a")?.status, "stopped");
  assert.match(crashed.units.find((unit) => unit.id === "bank-a")?.statusDetail ?? "", /should run/);
});

test("snapshots and plans are published as events", async () => {
  const { h, network, bus } = await setup();
  const seen: { topic: string; data: unknown }[] = [];
  bus.subscribe((topic, data) => seen.push({ topic, data }));
  const plan = await network.planFromSpec();
  await approveAll(network, plan);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(seen.some((event) => event.topic === "plan" && (event.data as Plan).id === plan.id && (event.data as Plan).state === "done"));
  assert.ok(seen.some((event) => event.topic === "network"));
  const count = seen.filter((event) => event.topic === "network").length;
  // An unchanged snapshot is not published again.
  await network.publishSnapshot();
  assert.equal(seen.filter((event) => event.topic === "network").length, count);
  void h;
});

test("a subscriber follows the network: the current snapshot, then each one that differs, until it unsubscribes", async () => {
  const { network, bus } = await setup();
  const seen: NetworkSnapshot[] = [];
  const unsubscribe = network.subscribe((snapshot) => seen.push(snapshot));
  await waitUntil(() => seen.length === 1);
  assert.deepEqual(
    seen[0]?.units.map((unit) => [unit.id, unit.status]),
    [
      ["global", "absent"],
      ["bank-a", "absent"],
      ["bank-b", "absent"],
    ],
  );
  // Nobody listens on the bus: a feature's subscription is enough to derive snapshots.
  assert.equal(bus.subscribers, 0);
  // An unchanged snapshot is not delivered again.
  await network.publishSnapshot();
  assert.equal(seen.length, 1);
  // Steps of a plan deliver what they change.
  const plan = await network.planFromSpec();
  await approveAll(network, plan);
  await waitUntil(() => seen.at(-1)?.units.every((unit) => unit.status === "running") === true);
  const count = seen.length;
  unsubscribe();
  unsubscribe();
  await network.change({ baseRevision: plan.specRevision, changes: [{ op: "set-intent", id: "bank-a", intent: "stopped" }] });
  await network.engine.idle();
  await network.publishSnapshot();
  assert.equal(seen.length, count, "nothing after unsubscribing");
});

test("while a feature follows, status is polled, so a crash reaches it without a plan", async () => {
  const { h, network } = await startedNetwork();
  const seen: NetworkSnapshot[] = [];
  const unsubscribe = network.subscribe((snapshot) => seen.push(snapshot));
  try {
    await waitUntil(() => seen.length === 1);
    h.world.hostsRunning = false;
    await waitUntil(() => seen.length === 2, 3_000);
    assert.equal(seen[1]?.hosts.find((host) => host.name === "canton")?.status, "interrupted");
  } finally {
    unsubscribe();
  }
});

test("lock() reads sandtable.lock.json as it is on disk: none before the first plan, unknown when it is broken", async () => {
  const { h, network } = await setup();
  assert.equal(await network.lock(), null);
  await network.planFromSpec();
  await network.engine.idle();
  const lock = await network.lock();
  assert.equal(lock?.stack.id, h.ctx.stack.manifest.id);
  assert.deepEqual(Object.keys(lock?.portBlocks ?? {}).sort(), ["bank-a", "bank-b", "global"]);
  await writeFile(h.ctx.project.lock, "{ not json");
  await assert.rejects(network.lock(), (error: unknown) => error instanceof ServiceError && error.code === "internal" && /cannot be read/.test(error.message));
});

test("env lists each unit's endpoints, parties, and an admin token", async () => {
  const { network } = await startedNetwork();
  const env = await network.env();
  assert.equal(env.network, "demo");
  assert.equal(env.audience, "https://canton.network.global");
  assert.deepEqual(
    env.units.map((unit) => unit.id),
    ["global", "bank-a", "bank-b"],
  );
  assert.equal(env.units[1]?.adminToken, "token-for-ledger-api-user");
  assert.equal(env.units[1]?.endpoints[0]?.address, "http://127.0.0.1:20175");
});

test("unit logs come from its hosts, attributed by unit id", async () => {
  const { h, network } = await startedNetwork();
  h.world.logLines["st-demo-canton"] = [
    "2026-11-30T10:00:01.000Z INFO participant bank-a connected",
    "2026-11-30T10:00:02.000Z WARN participant bank-ab is a different unit",
    "2026-11-30T10:00:03.000Z INFO sequencer started",
  ];
  h.world.logLines["st-demo-splice"] = ["2026-11-30T10:00:00.500Z ERROR validator bank-a: onboarding failed"];
  const lines = await network.unitLogs("bank-a");
  assert.deepEqual(
    lines.map((line) => [line.host, line.level, line.text]),
    [
      ["splice", "ERROR", "ERROR validator bank-a: onboarding failed"],
      ["canton", "INFO", "INFO participant bank-a connected"],
    ],
  );
  const sv = await network.unitLogs("global");
  assert.ok(sv.some((line) => line.text === "INFO sequencer started"));
  assert.ok(!sv.some((line) => line.unit === "bank-a"));
  await assert.rejects(network.unitLogs("nobody"), (error: unknown) => error instanceof ServiceError && error.code === "not-found");
});

test("a crashed host is started again by a plan the daemon makes, a bounded number of times", async () => {
  const { h, network } = await startedNetwork();
  assert.equal(await network.supervise(), null, "nothing crashed");
  const crash = (): void => {
    h.world.hostsRunning = false;
    h.world.hostsExitCode = 137;
  };
  for (let time = 1; time <= 3; time++) {
    crash();
    const plan = await network.supervise();
    assert.ok(plan !== null, `crash ${time} is recovered`);
    assert.match(plan.title, /Start the shared processes again after a crash: canton exited with code 137/);
    assert.ok(plan.steps.every((step) => step.class === "safe"));
    await network.engine.idle();
    assert.equal(network.plan(plan.id).state, "done");
    assert.ok(h.world.hostsRunning);
  }
  // A fourth crash within the window is left for a person.
  crash();
  assert.equal(await network.supervise(), null);
  assert.ok(h.logs.some((line) => line.includes("started again 3 times")));
  const status = await network.snapshot();
  assert.equal(status.hosts.find((host) => host.name === "canton")?.status, "interrupted");
});

test("hosts stopped from outside, as by a Docker restart, are not started again by themselves", async () => {
  const { h, network } = await startedNetwork();
  h.world.hostsRunning = false;
  h.world.allStopped = true;
  h.world.hostsExitCode = 143;
  assert.equal(await network.supervise(), null);
  assert.equal((await network.snapshot()).hosts.find((host) => host.name === "canton")?.status, "interrupted");
  // Nor while the network is meant to be stopped, or while a plan is open.
  const ids = ["global", "bank-a", "bank-b"];
  h.world.hostsRunning = true;
  h.world.allStopped = false;
  const down = await network.change({
    baseRevision: await revision(h),
    changes: ids.map((id) => ({ op: "set-intent" as const, id, intent: "stopped" as const })),
  });
  assert.equal((await approveAll(network, down)).state, "done");
  h.world.hostsExitCode = 1;
  assert.equal(await network.supervise(), null);
});

test("a running step says when it started and what it waits for, and stops saying it once it ends", async () => {
  const { h, network, bus } = await startedNetwork();
  const published: Plan[] = [];
  bus.subscribe((topic, data) => {
    if (topic === "plan") published.push(data as Plan);
  });
  let release!: () => void;
  h.world.holdWait = new Promise((resolve) => (release = resolve));
  const plan = await network.change({ baseRevision: await revision(h), changes: [{ op: "add-validator", id: "issuer" }] });
  const approving = approveAll(network, plan);
  const waitStep = (): Plan["steps"][number] | undefined => network.plan(plan.id).steps.find((step) => step.id === "apply/wait");
  await waitUntil(() => waitStep()?.progress === "waiting for the fake hosts");
  assert.equal(waitStep()?.state, "running");
  assert.ok(Number.isFinite(Date.parse(waitStep()?.startedAt ?? "")), "it says when it started");
  assert.ok(
    published.some((item) => item.steps.find((step) => step.id === "apply/wait")?.progress === "waiting for the fake hosts"),
    "the progress is published with the plan",
  );
  h.world.holdWait = null;
  release();
  const done = await approving;
  assert.equal(done.state, "done");
  assert.equal(done.steps.find((step) => step.id === "apply/wait")?.progress, null);
});
