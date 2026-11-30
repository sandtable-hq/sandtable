import assert from "node:assert/strict";
import { test } from "node:test";
import { initialNetwork, initialPlan } from "../../mock/fixtures.ts";
import type { Plan } from "../../provisional-contracts.ts";
import { activePlan, approvalFor, buildGraph, intentLabel, pendingPlan, planTransitions, portRange, restartingHosts, unitDetail } from "./view-model.ts";

const now = new Date("2026-11-30T12:00:00Z");
const network = initialNetwork(now);
const plan = initialPlan(now);

test("the mock network has an SV and four validators in mixed states", () => {
  const statuses = network.units.map((u) => `${u.kind}:${u.id}:${u.status}`);
  assert.deepEqual(statuses, [
    "sv:global:running",
    "validator:bank-a:running",
    "validator:bank-b:degraded",
    "validator:issuer:stopped",
    "validator:market:failed",
  ]);
});

test("the pending plan adds a validator and restarts the shared processes", () => {
  assert.equal(pendingPlan([plan])?.id, plan.id);
  assert.equal(activePlan([plan]), null);
  assert.deepEqual(plan.restart?.hosts, ["canton", "splice"]);
  assert.deepEqual(approvalFor(plan), { specRevision: plan.specRevision, steps: ["s4"] });
});

test("the graph draws the SV first, validators after, and the added validator as pending", () => {
  const graph = buildGraph(network, [plan]);
  assert.deepEqual(
    graph.nodes.map((n) => [n.id, n.status, n.detail ?? null, n.pending ?? false]),
    [
      ["global", "running", null, false],
      ["bank-a", "running", null, false],
      ["bank-b", "degraded", null, false],
      ["issuer", "stopped", "parked", false],
      ["market", "failed", null, false],
      ["bank-c", "absent", "added by plan", true],
    ],
  );
  assert.deepEqual(
    graph.edges.map((e) => `${e.from}->${e.to}:${e.state}`),
    ["bank-a->global:up", "bank-b->global:up", "issuer->global:down", "market->global:up", "bank-c->global:pending"],
  );
});

test("while the restart step runs, nodes in the restarting hosts say so", () => {
  const running: Plan = {
    ...plan,
    state: "running",
    steps: plan.steps.map((s) => ({ ...s, state: s.id === "s4" ? "running" : s.id < "s4" ? "done" : "pending" })),
  };
  assert.deepEqual(restartingHosts(running), ["canton", "splice"]);
  const withNewUnit = {
    ...network,
    units: [...network.units, { ...network.units[1]!, id: "bank-c", status: "joining" as const, portBase: 20500 }],
    links: [...network.links, { from: "bank-c", to: "global", state: "disconnected" as const }],
  };
  const graph = buildGraph(withNewUnit, [running]);
  const activity = Object.fromEntries(graph.nodes.map((n) => [n.id, n.activity ?? null]));
  assert.deepEqual(activity, {
    global: "restarting",
    "bank-a": "restarting",
    "bank-b": "restarting",
    issuer: null,
    market: "restarting",
    "bank-c": null,
  });
  assert.equal(graph.nodes.filter((n) => n.pending).length, 0, "no ghost once the unit exists");
  assert.equal(graph.edges.find((e) => e.from === "bank-c")?.state, "pending");
  assert.deepEqual(restartingHosts({ ...running, steps: running.steps.map((s) => ({ ...s, state: "done" })) }), []);
});

test("parked is a shared-layout word, and units out of the spec say so", () => {
  const issuer = network.units.find((u) => u.id === "issuer");
  assert.ok(issuer);
  assert.equal(unitDetail(issuer, "shared"), "parked");
  assert.equal(unitDetail(issuer, "isolated"), null);
  assert.equal(intentLabel(issuer, "shared"), "stopped (parked)");
  assert.equal(unitDetail({ ...issuer, inSpec: false }, "shared"), "not in spec");
  assert.equal(portRange(issuer), "20300–20399");
  assert.equal(portRange({ ...issuer, portBase: null }), "none yet");
});

test("plan transitions are found for notifications", () => {
  const done: Plan = { ...plan, state: "done" };
  assert.deepEqual(
    planTransitions([plan], [done]).map((t) => [t.plan.state, t.from]),
    [["done", "awaiting-approval"]],
  );
  assert.deepEqual(planTransitions([plan], [plan]), []);
  assert.deepEqual(
    planTransitions([], [plan]).map((t) => t.from),
    [null],
  );
});
