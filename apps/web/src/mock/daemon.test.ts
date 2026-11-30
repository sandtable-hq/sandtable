import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiClient } from "../data/http.ts";
import { connectEventStream } from "../data/sse.ts";
import { coreRoutes, type NetworkSnapshot, type Plan } from "../provisional-contracts.ts";
import { createMockDaemon, MOCK_TOKEN } from "./daemon.ts";
import { DOCKER_LIMIT_MIB, estimateMiB } from "./fixtures.ts";

function setup() {
  const daemon = createMockDaemon({ latencyMs: 0, stepMs: 1, heartbeatMs: 60_000 });
  const api = createApiClient({ baseUrl: "", getToken: () => MOCK_TOKEN, fetch: daemon.fetch });
  return { daemon, api };
}

test("the mock daemon refuses requests without the session token", async () => {
  const daemon = createMockDaemon({ latencyMs: 0 });
  const api = createApiClient({ baseUrl: "", getToken: () => "wrong", fetch: daemon.fetch });
  await assert.rejects(api.call(coreRoutes.network, {}), { status: 401 });
  daemon.close();
});

test("the memory estimate follows the memory model in PLAN.md section 3", async () => {
  const { daemon, api } = setup();
  const [plan] = await api.call(coreRoutes.plans, {});
  assert.deepEqual(plan?.memory, { beforeMiB: estimateMiB(3), afterMiB: estimateMiB(4), limitMiB: DOCKER_LIMIT_MIB });
  assert.equal(((plan?.memory?.afterMiB ?? 0) / 1024).toFixed(1), "5.4");
  daemon.close();
});

test("an approval must name the plan's revision and exactly the steps that wait", async () => {
  const { daemon, api } = setup();
  const id = "plan-0007";
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id }, body: { specRevision: "old", steps: ["s4"] } }), { code: "stale-revision" });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id }, body: { specRevision: "rev-8c1d4e", steps: [] } }), { code: "bad-approval" });
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id: "nope" }, body: { specRevision: "rev-8c1d4e", steps: ["s4"] } }), { status: 404 });
  daemon.close();
});

test("approving the plan plays it out over the event stream until the new validator runs", async () => {
  const { daemon, api } = setup();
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

  const started = await api.call(coreRoutes.approvePlan, {
    params: { id: "plan-0007" },
    body: { specRevision: "rev-8c1d4e", steps: ["s4"] },
  });
  assert.equal(started.state, "running");
  await daemon.whenIdle();

  const network = await api.call(coreRoutes.network, {});
  const added = network.units.find((u) => u.id === "bank-c");
  assert.equal(added?.status, "running");
  assert.equal(network.links.find((l) => l.from === "bank-c")?.state, "connected");
  assert.ok(network.hosts.every((h) => h.status === "running"));
  assert.ok(network.hosts.find((h) => h.name === "canton")?.units.includes("bank-c"));

  const [plan] = await api.call(coreRoutes.plans, {});
  assert.equal(plan?.state, "done");
  assert.ok(plan?.steps.every((s) => s.state === "done"));

  controller.abort();
  await streaming;
  daemon.close();

  // The stream opened with the current state, then followed every change in order.
  const topics = seen.map((e) => e.topic);
  assert.equal(topics[0], "network");
  assert.equal(topics[1], "plan");
  const hostStates = seen.filter((e) => e.topic === "network").map((e) => (e.data as NetworkSnapshot).hosts.find((h) => h.name === "canton")?.status);
  assert.ok(hostStates.includes("creating"), "the canton host restarts");
  const lastPlan = seen.filter((e) => e.topic === "plan").at(-1)?.data as Plan;
  assert.equal(lastPlan.state, "done");
  const newUnitStates = seen
    .filter((e) => e.topic === "network")
    .map((e) => (e.data as NetworkSnapshot).units.find((u) => u.id === "bank-c")?.status)
    .filter((s) => s !== undefined);
  assert.deepEqual([...new Set(newUnitStates)], ["creating", "joining", "running"]);
});

test("a cancelled plan cannot be approved", async () => {
  const { daemon, api } = setup();
  const cancelled = await api.call(coreRoutes.cancelPlan, { params: { id: "plan-0007" } });
  assert.equal(cancelled.state, "cancelled");
  await assert.rejects(api.call(coreRoutes.approvePlan, { params: { id: "plan-0007" }, body: { specRevision: "rev-8c1d4e", steps: ["s4"] } }), {
    code: "not-awaiting-approval",
  });
  daemon.close();
});
