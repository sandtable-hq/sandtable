import assert from "node:assert/strict";
import { test } from "node:test";
import type { NetworkSnapshot } from "@sandtable/model";
import { applyEffect, planChanges } from "./changes.ts";
import { initialScenario } from "./scenario.ts";

const options = { id: "p-offline", specRevision: "r", createdAt: "2026-12-01T00:00:00Z" };

function running(network: NetworkSnapshot): string {
  const unit = network.units.find((u) => u.kind === "validator" && u.intent === "running" && u.status === "running");
  assert.ok(unit, "the scenario has a running validator");
  return unit.id;
}

test("taking a validator offline and bringing it online are safe plans with no restart", () => {
  const network = initialScenario(new Date("2026-12-01T00:00:00Z")).network;
  const id = running(network);
  const offline = planChanges(network, [{ op: "set-intent", id, intent: "offline" }], options);
  assert.equal(offline.plan.restart, null);
  assert.deepEqual(
    offline.plan.steps.map((s) => s.class),
    ["safe"],
  );
  assert.match(offline.plan.title, /offline/);

  const step = offline.plan.steps[0]!;
  let after = network;
  for (const effect of offline.effects[step.id]?.end ?? []) after = applyEffect(after, effect, new Date());
  const unit = after.units.find((u) => u.id === id)!;
  assert.equal(unit.intent, "offline");
  assert.equal(unit.status, "stopped");
  assert.equal(after.links.find((l) => l.from === id)?.state, "disconnected");

  const online = planChanges(after, [{ op: "set-intent", id, intent: "running" }], { ...options, id: "p-online" });
  assert.equal(online.plan.restart, null);
  let back = after;
  for (const effect of online.effects[online.plan.steps[0]!.id]?.end ?? []) back = applyEffect(back, effect, new Date());
  assert.equal(back.units.find((u) => u.id === id)?.status, "running");
  assert.equal(back.units.find((u) => u.id === id)?.intent, "running");
});
