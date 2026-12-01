import assert from "node:assert/strict";
import { test } from "node:test";
import { API_ERROR_CODES, EnvSchema, coreRoutes, type ApiClient, type NetworkSnapshot, type Plan } from "@sandtable/model";
import { ApiError, createApiClient } from "../data/http.ts";
import { connectEventStream } from "../data/sse.ts";
import { createMockDaemon, MOCK_TOKEN, type MockDaemon } from "./daemon.ts";
import { DOCKER_LIMIT_MIB, estimateMiB } from "./fixtures.ts";
import { INITIAL_PLAN_ID } from "./scenario.ts";

function setup() {
  const daemon = createMockDaemon({ latencyMs: 0, stepMs: 1, heartbeatMs: 60_000 });
  const api = createApiClient({ baseUrl: "", getToken: () => MOCK_TOKEN, fetch: daemon.fetch });
  return { daemon, api };
}

/** Records every event until the returned function is called. */
function record(daemon: MockDaemon) {
  const controller = new AbortController();
  const seen: Array<{ topic: string; data: unknown }> = [];
  const streaming = connectEventStream({
    url: "/api/events",
    fetch: daemon.fetch,
    headers: () => ({ Authorization: `Bearer ${MOCK_TOKEN}` }),
    onMessage: (m) => seen.push({ topic: m.event, data: JSON.parse(m.data) }),
    signal: controller.signal,
    sleep: async () => {},
  });
  return {
    seen,
    networks: () => seen.filter((e) => e.topic === "network").map((e) => e.data as NetworkSnapshot),
    async stop() {
      controller.abort();
      await streaming;
    },
  };
}

async function approveAll(api: ApiClient, plan: Plan): Promise<Plan> {
  const steps = plan.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id);
  return api.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: { specRevision: plan.specRevision, steps } });
}

test("the mock daemon refuses requests without the session token, with the model's error body", async () => {
  const daemon = createMockDaemon({ latencyMs: 0 });
  const response = await daemon.fetch("/api/network", { headers: { Authorization: "Bearer wrong" } });
  assert.equal(response.status, 401);
  const body = (await response.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, "unauthorized");
  assert.ok((API_ERROR_CODES as readonly string[]).includes(body.error.code));
  const api = createApiClient({ baseUrl: "", getToken: () => "wrong", fetch: daemon.fetch });
  await assert.rejects(api.call(coreRoutes.network, {}), { status: 401, code: "unauthorized" });
  daemon.close();
});

test("the network has the model's fields: activity, endpoints, departed units, and memory", async () => {
  const { daemon, api } = setup();
  const network = await api.call(coreRoutes.network, {});
  assert.ok(network.units.every((u) => u.activity === null));
  assert.ok(network.units.every((u) => u.endpoints.some((e) => e.name === "admin-api" && e.auth === "none")));
  assert.deepEqual(
    network.departed.map((d) => d.id),
    ["bank-b", "broker"],
  );
  assert.ok(network.memory && network.memory.usedMiB > 0 && network.memory.dockerMiB === DOCKER_LIMIT_MIB);
  assert.ok(network.hosts.every((h) => h.memoryMiB !== null && h.limitMiB !== null));
  assert.equal(network.appliedSpecRevision === network.specRevision, false, "the pending plan is not applied yet");
  daemon.close();
});

test("the memory estimate follows the memory model in PLAN.md section 3", async () => {
  const { daemon, api } = setup();
  const [plan] = await api.call(coreRoutes.plans, {});
  assert.deepEqual(plan?.memory, { beforeMiB: estimateMiB(3), afterMiB: estimateMiB(4), limitMiB: DOCKER_LIMIT_MIB });
  assert.equal(plan?.memory?.afterMiB, 5400, "4200 MiB and 300 MiB for each of four running validators");
  daemon.close();
});

test("an approval must name the plan's revision and exactly the steps that wait", async () => {
  const { daemon, api } = setup();
  const id = INITIAL_PLAN_ID;
  const plan = await api.call(coreRoutes.plan, { params: { id } });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id }, body: { specRevision: "old", steps: ["s5"] } }), { code: "stale-revision" });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id }, body: { specRevision: plan.specRevision, steps: [] } }), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "invalid-request");
    assert.ok(Array.isArray(error.details), "the schema's issues come back as details");
    return true;
  });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id }, body: { specRevision: plan.specRevision, steps: ["s1"] } }), {
    code: "invalid-request",
  });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id: "nope" }, body: { specRevision: plan.specRevision, steps: ["s5"] } }), {
    status: 404,
    code: "not-found",
  });
  daemon.close();
});

test("approving the plan plays it out over the event stream until the new validator runs", async () => {
  const { daemon, api } = setup();
  const events = record(daemon);
  const plan = await api.call(coreRoutes.plan, { params: { id: INITIAL_PLAN_ID } });
  assert.deepEqual(
    plan.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.class),
    ["disruptive"],
  );
  const started = await approveAll(api, plan);
  assert.equal(started.state, "running");
  await daemon.whenIdle();

  const network = await api.call(coreRoutes.network, {});
  const added = network.units.find((u) => u.id === "bank-c");
  assert.equal(added?.status, "running");
  assert.equal(added?.portBase, 20500);
  assert.ok(added?.participantId?.startsWith("PAR::bank-c::"), "the identity is recorded");
  assert.equal(network.links.find((l) => l.from === "bank-c")?.state, "connected");
  assert.ok(network.hosts.every((h) => h.status === "running"));
  assert.ok(network.hosts.find((h) => h.name === "canton")?.units.includes("bank-c"));
  assert.ok(
    network.units.every((u) => u.activity === null),
    "nothing is restarting any more",
  );
  assert.equal(network.appliedSpecRevision, network.specRevision);
  assert.ok(network.memory !== null);

  const done = await api.call(coreRoutes.plan, { params: { id: INITIAL_PLAN_ID } });
  assert.equal(done.state, "done");
  assert.ok(done.steps.every((s) => s.state === "done"));
  await events.stop();
  daemon.close();

  // The stream opened with the current state, then followed every change in order.
  const topics = events.seen.map((e) => e.topic);
  assert.equal(topics[0], "network");
  assert.equal(topics[1], "plan");
  const networks = events.networks();
  assert.ok(
    networks.some((n) => n.hosts.find((h) => h.name === "canton")?.status === "creating"),
    "the canton host restarts",
  );
  // While the shared processes restart, every unit in them says so and keeps its status.
  const restarting = networks.find((n) => n.units.some((u) => u.activity === "restarting"));
  assert.ok(restarting);
  assert.deepEqual(
    restarting.units.filter((u) => u.activity === "restarting").map((u) => `${u.id}:${u.status}`),
    ["global:running", "bank-a:running", "bank-b:degraded", "market:failed"],
  );
  assert.equal(restarting.memory, null, "a restarting host has no memory reading");
  const lastPlan = events.seen.filter((e) => e.topic === "plan").at(-1)?.data as Plan;
  assert.equal(lastPlan.state, "done");
  const newUnitStates = networks.map((n) => n.units.find((u) => u.id === "bank-c")?.status).filter((s) => s !== undefined);
  assert.deepEqual([...new Set(newUnitStates)], ["creating", "joining", "running"]);
});

test("a cancelled plan cannot be approved", async () => {
  const { daemon, api } = setup();
  const cancelled = await api.call(coreRoutes.cancelPlan, { params: { id: INITIAL_PLAN_ID } });
  assert.equal(cancelled.state, "cancelled");
  await assert.rejects(approveAll(api, { ...cancelled, steps: cancelled.steps.map((s) => ({ ...s, state: "awaiting-approval" })) }), {
    code: "invalid-request",
  });
  daemon.close();
});

test("removing a validator is destructive, and the unit becomes departed", async () => {
  const { daemon, api } = setup();
  const before = await api.call(coreRoutes.network, {});
  const plan = await api.call(coreRoutes.changeNetwork, { body: { baseRevision: before.specRevision, changes: [{ op: "remove-unit", id: "bank-a" }] } });
  // The spec still adds bank-c, which has not run: one plan carries both changes, with one restart.
  assert.equal(plan.title, "Add validator bank-c and remove validator bank-a");
  assert.deepEqual(plan.removes, ["bank-a"]);
  assert.deepEqual(
    plan.steps.filter((s) => s.class !== "safe").map((s) => s.class),
    ["disruptive", "destructive"],
  );
  assert.equal(
    plan.steps.find((s) => s.class === "destructive")?.loses,
    "the databases participant-bank-a and validator-bank-a, with the ledger data and keys of bank-a; its onboarding secret; and its port block 20100–20199. " +
      "Its license and party hostings stay on the synchronizer",
  );

  // The new revision cancelled the plan that had not started.
  const previous = await api.call(coreRoutes.plan, { params: { id: INITIAL_PLAN_ID } });
  assert.equal(previous.state, "cancelled");

  await approveAll(api, plan);
  await daemon.whenIdle();
  const after = await api.call(coreRoutes.network, {});
  assert.equal(
    after.units.find((u) => u.id === "bank-a"),
    undefined,
  );
  assert.equal(
    after.links.find((l) => l.from === "bank-a"),
    undefined,
  );
  const departed = after.departed.find((d) => d.id === "bank-a");
  assert.ok(departed);
  assert.equal(departed.participantId, before.units.find((u) => u.id === "bank-a")?.participantId, "it keeps its participant id");
  daemon.close();
});

test("parking and bringing back are one restart, and parking keeps the unit", async () => {
  const { daemon, api } = setup();
  const { specRevision } = await api.call(coreRoutes.network, {});
  const plan = await api.call(coreRoutes.changeNetwork, {
    body: {
      baseRevision: specRevision,
      changes: [
        { op: "set-intent", id: "bank-a", intent: "stopped" },
        { op: "set-intent", id: "issuer", intent: "running" },
      ],
    },
  });
  assert.equal(plan.title, "Add validator bank-c, park bank-a, and bring back issuer");
  assert.equal(plan.steps.filter((s) => s.title.startsWith("Restart")).length, 1);
  await approveAll(api, plan);
  await daemon.whenIdle();
  const after = await api.call(coreRoutes.network, {});
  const bankA = after.units.find((u) => u.id === "bank-a");
  const issuer = after.units.find((u) => u.id === "issuer");
  assert.deepEqual([bankA?.status, bankA?.intent, bankA?.hosts], ["stopped", "stopped", ["postgres"]]);
  assert.deepEqual([issuer?.status, issuer?.intent], ["running", "running"]);
  assert.equal(after.links.find((l) => l.from === "issuer")?.state, "connected");
  daemon.close();
});

test("changes are checked against the revision, the schema, and the network", async () => {
  const { daemon, api } = setup();
  const { specRevision } = await api.call(coreRoutes.network, {});
  await assert.rejects(api.call(coreRoutes.changeNetwork, { body: { baseRevision: "old", changes: [{ op: "add-validator", id: "bank-d" }] } }), {
    code: "stale-revision",
  });
  await assert.rejects(api.call(coreRoutes.changeNetwork, { body: { baseRevision: specRevision, changes: [{ op: "add-validator", id: "Bad Name" }] } }), {
    code: "invalid-request",
  });
  await assert.rejects(
    api.call(coreRoutes.changeNetwork, {
      body: {
        baseRevision: specRevision,
        changes: [
          { op: "add-validator", id: "bank-a" },
          { op: "remove-unit", id: "global" },
        ],
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "invalid-spec");
      assert.deepEqual(
        (error.details as Array<{ path: string }>).map((p) => p.path),
        ["changes.0.id", "changes.1.id"],
      );
      return true;
    },
  );
  // Nothing was planned: the pending plan still waits.
  const plans = await api.call(coreRoutes.plans, {});
  assert.deepEqual(
    plans.map((p) => p.state),
    ["awaiting-approval"],
  );
  daemon.close();
});

test("the other core routes answer in the model's shapes", async () => {
  const { daemon, api } = setup();
  const env = await api.call(coreRoutes.env, {});
  assert.equal(env.network, "demo");
  assert.ok(env.units.every((u) => u.endpoints.length > 0 && u.adminToken.length > 0));
  assert.deepEqual(EnvSchema.parse(env), env, "the versioned contract");
  assert.deepEqual(env.units.find((u) => u.id === "bank-a")?.users, ["alice-app", "ops-dashboard"]);
  const minted = await api.call(coreRoutes.token, { body: { unit: "bank-a", user: "alice-app" } });
  assert.deepEqual(minted, { unit: "bank-a", user: "alice-app", audience: env.audience, token: "mock-token-bank-a-alice-app" });
  await assert.rejects(api.call(coreRoutes.token, { body: { unit: "nobody", user: "alice-app" } }), { code: "not-found" });
  const lines = await api.call(coreRoutes.unitLogs, { params: { id: "bank-b" } });
  assert.ok(lines.length > 0 && lines.every((l) => l.unit === "bank-b" || l.unit === null), "lines of bank-b, and of its processes as a whole");
  assert.ok(
    lines.some((l) => l.level === "WARN"),
    "bank-b is degraded",
  );
  await assert.rejects(api.call(coreRoutes.unitLogs, { params: { id: "nobody" } }), { code: "not-found" });
  const fromSpec = await api.call(coreRoutes.planFromSpec, {});
  assert.equal(fromSpec.id, INITIAL_PLAN_ID, "the plan for the current revision");
  const unknown = await daemon.fetch("/api/nothing", { headers: { Authorization: `Bearer ${MOCK_TOKEN}` } });
  assert.equal(unknown.status, 404);
  daemon.close();
});

test("changes that have not run go into the next plan, and cancelling a plan keeps them in the spec", async () => {
  const { daemon, api } = setup();
  const first = await api.call(coreRoutes.network, {});
  const cancelled = await api.call(coreRoutes.cancelPlan, { params: { id: INITIAL_PLAN_ID } });
  assert.equal(cancelled.state, "cancelled");
  // The spec still adds bank-c: a plan from the spec carries it.
  const fromSpec = await api.call(coreRoutes.planFromSpec, {});
  assert.deepEqual(fromSpec.adds, ["bank-c"]);
  assert.equal(fromSpec.specRevision, first.specRevision);
  // Adding two more makes one plan for all three, with one restart.
  const plan = await api.call(coreRoutes.changeNetwork, {
    body: {
      baseRevision: first.specRevision,
      changes: [
        { op: "add-validator", id: "bank-d" },
        { op: "add-validator", id: "bank-e" },
      ],
    },
  });
  assert.deepEqual(plan.adds, ["bank-c", "bank-d", "bank-e"]);
  assert.equal(plan.steps.filter((s) => s.title.startsWith("Restart")).length, 1);
  // Adding bank-c again is refused, and the problem is named by its place in the request.
  await assert.rejects(
    api.call(coreRoutes.changeNetwork, { body: { baseRevision: plan.specRevision, changes: [{ op: "add-validator", id: "bank-c" }] } }),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.deepEqual(
        (error.details as Array<{ path: string }>).map((p) => p.path),
        ["changes.0.id"],
      );
      return true;
    },
  );
  await approveAll(api, plan);
  await daemon.whenIdle();
  const after = await api.call(coreRoutes.network, {});
  assert.deepEqual(
    ["bank-c", "bank-d", "bank-e"].map((id) => after.units.find((u) => u.id === id)?.status),
    ["running", "running", "running"],
  );
  assert.equal(after.appliedSpecRevision, after.specRevision);
  const nothing = await api.call(coreRoutes.planFromSpec, {});
  assert.equal(nothing.title, "Nothing to change", "nothing is left to run");
  daemon.close();
});

test("a running plan can be cancelled before its restart, and the units it began to create are left out", async () => {
  const daemon = createMockDaemon({ latencyMs: 0, stepMs: 60, heartbeatMs: 60_000 });
  const api = createApiClient({ baseUrl: "", getToken: () => MOCK_TOKEN, fetch: daemon.fetch });
  const [plan] = await api.call(coreRoutes.plans, {});
  assert.ok(plan);
  await approveAll(api, plan);
  const asked = await api.call(coreRoutes.cancelPlan, { params: { id: plan.id } });
  assert.ok(
    asked.steps.some((s) => s.state === "cancelled"),
    "steps that have not started are cancelled at once",
  );
  await daemon.whenIdle();
  const ended = await api.call(coreRoutes.plan, { params: { id: plan.id } });
  assert.equal(ended.state, "cancelled");
  assert.equal(ended.steps.find((s) => s.id === plan.restart?.stepId)?.state, "cancelled", "the restart never started");
  const network = await api.call(coreRoutes.network, {});
  assert.equal(
    network.units.find((u) => u.id === "bank-c"),
    undefined,
  );
  assert.notEqual(network.appliedSpecRevision, network.specRevision, "the change stays in the spec");
  daemon.close();
});

test("a running plan whose restart has started is carried to the end", async () => {
  const { daemon, api } = setup();
  const [plan] = await api.call(coreRoutes.plans, {});
  assert.ok(plan);
  await approveAll(api, plan);
  await daemon.whenIdle();
  await assert.rejects(api.call(coreRoutes.cancelPlan, { params: { id: plan.id } }), { code: "invalid-request" });
  daemon.close();
});
