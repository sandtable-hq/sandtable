import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueryCache } from "../data/cache.ts";
import { createEventHub } from "../data/events.ts";
import { initialNetwork, initialPlan } from "../mock/fixtures.ts";
import { CORE_QUERY_KEYS, type Plan } from "../provisional-contracts.ts";
import { syncCoreResources, upsertPlan } from "./core-sync.ts";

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
