import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiClient, NetworkSnapshot, Plan } from "@sandtable/model";
import { createQueryCache } from "../data/cache.ts";
import { createEventHub } from "../data/events.ts";
import { initialNetwork } from "../mock/fixtures.ts";
import { initialPlan } from "../mock/scenario.ts";
import { CORE_QUERY_KEYS, loadNetwork, loadPlans, parseEnv, parseNetworkSnapshot, parsePlan, syncCoreResources, upsertPlan } from "./core-sync.ts";

const now = new Date("2026-11-30T12:00:00Z");

test("network and plan events land in the cache", () => {
  const { hub, dispatch } = createEventHub();
  const cache = createQueryCache();
  const bad: string[] = [];
  const stop = syncCoreResources(hub, cache, (t) => bad.push(t));
  const plan = initialPlan(now);

  dispatch({ event: "network", data: JSON.stringify(initialNetwork(now)), lastEventId: "1" });
  dispatch({ event: "plan", data: JSON.stringify(plan), lastEventId: "2" });
  dispatch({ event: "plan", data: JSON.stringify({ ...plan, state: "running" }), lastEventId: "3" });
  dispatch({ event: "plan", data: JSON.stringify({ nonsense: true }), lastEventId: "4" });

  assert.equal(cache.get<{ name: string }>(CORE_QUERY_KEYS.network).data?.name, "demo");
  assert.deepEqual(
    cache.get<Plan[]>(CORE_QUERY_KEYS.plans).data?.map((p) => p.state),
    ["running"],
  );
  assert.deepEqual(bad, ["plan"]);

  stop();
  dispatch({ event: "plan", data: JSON.stringify({ ...plan, state: "done" }), lastEventId: "5" });
  assert.deepEqual(
    cache.get<Plan[]>(CORE_QUERY_KEYS.plans).data?.map((p) => p.state),
    ["running"],
  );
});

test("env events land in the cache, checked with the model's schema", () => {
  const { hub, dispatch } = createEventHub();
  const cache = createQueryCache();
  const bad: string[] = [];
  const stop = syncCoreResources(hub, cache, (t) => bad.push(t));
  const env = { version: 1, network: "demo", audience: "a", units: [] };
  dispatch({ event: "env", data: JSON.stringify(env), lastEventId: "1" });
  dispatch({ event: "env", data: JSON.stringify({ network: "demo", audience: "a", units: [] }), lastEventId: "2" });
  assert.deepEqual(cache.get(CORE_QUERY_KEYS.env).data, { ...env, apps: [] }, "an env from before apps reads as one of no app");
  assert.deepEqual(bad, ["env"], "an env without a version is refused");
  assert.equal(parseEnv(null), null);
  stop();
});

test("plans are replaced by id or appended", () => {
  const a = initialPlan(now);
  const b = { ...a, id: "plan-0008" };
  assert.deepEqual(
    upsertPlan(undefined, a).map((p) => p.id),
    ["plan-0007"],
  );
  assert.deepEqual(
    upsertPlan([a], b).map((p) => p.id),
    ["plan-0007", "plan-0008"],
  );
  assert.equal(upsertPlan([a, b], { ...a, state: "done" })[0]?.state, "done");
});

test("snapshots and plans are checked in full with the model's schemas", () => {
  const network = initialNetwork(now);
  assert.deepEqual(parseNetworkSnapshot(network), network);
  const { departed: _departed, ...withoutDeparted } = network;
  assert.equal(parseNetworkSnapshot(withoutDeparted), null);
  assert.equal(parseNetworkSnapshot({ ...network, units: [{ id: "x" }] }), null);
  assert.equal(parseNetworkSnapshot(null), null);
  // Deeper than the arrays: a status the model does not know, or a host's memory as text.
  const [unit] = network.units;
  assert.ok(unit !== undefined);
  assert.equal(parseNetworkSnapshot({ ...network, units: [{ ...unit, status: "sleeping" }] }), null);
  assert.equal(parseNetworkSnapshot({ ...network, hosts: [{ name: "canton", status: "running", units: [], memoryMiB: "1 GiB", limitMiB: null }] }), null);
  // A field the model does not name is dropped, not passed to screens.
  assert.equal("extra" in (parseNetworkSnapshot({ ...network, extra: true }) ?? {}), false);

  const plan = initialPlan(now);
  assert.deepEqual(parsePlan(plan), plan);
  assert.equal(parsePlan({ ...plan, steps: [{ ...plan.steps[0], class: "risky" }] }), null);
});

test("the core loaders refuse answers that do not have the model's shape", async () => {
  const answering = (data: unknown): ApiClient => ({ call: async <P, B, R>() => data as R });
  const signal = new AbortController().signal;
  const network: NetworkSnapshot = initialNetwork(now);
  assert.equal((await loadNetwork(answering(network), signal)).name, "demo");
  await assert.rejects(loadNetwork(answering({ name: "demo" }), signal), (error: unknown) => {
    assert.equal((error as { code?: unknown }).code, "bad-response");
    assert.match((error as Error).message, /does not have the expected shape\. At /);
    return true;
  });
  assert.equal((await loadPlans(answering([initialPlan(now)]), signal)).length, 1);
  await assert.rejects(loadPlans(answering([{ id: "p" }]), signal), { code: "bad-response" });
  await assert.rejects(loadPlans(answering({}), signal), { code: "bad-response" });
});
