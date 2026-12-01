import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, type CollectorState, type LedgerUpdate } from "@sandtable/model";
import { ADMIN_USER, type FakeLedgerApi } from "./fake-nodes.ts";
import { COLLECTOR_SCENARIOS, collectorScenario, readAll, type CollectorScenario } from "./scenarios.ts";

// A minimal collector that follows PLAN.md section 8.2, to show each scenario's expectations can be
// met by reading only through NodeAccess. The real collectors live in packages/services.
async function collect(scenario: CollectorScenario): Promise<{ state: CollectorState; held: LedgerUpdate[]; coverageStartOffset: number | null }> {
  const ledger = scenario.nodes.ledger(scenario.unit, scenario.actor) as FakeLedgerApi;
  const held = new Map<number, LedgerUpdate>();
  try {
    const pruned = await ledger.latestPrunedOffset();
    let offset = pruned;
    let retries = 0;
    for (;;) {
      let page;
      try {
        page = await ledger.updatesPage({ afterOffset: offset, maxPageSize: 2, filter: { kind: "any-party" } });
      } catch (error) {
        if (error instanceof NodeError && error.reason === "unreachable" && retries < 3) {
          retries += 1;
          continue;
        }
        throw error;
      }
      for (const update of page.updates) held.set(update.header.offset, update);
      if (page.updates.length === 0 || page.highestOffset <= offset) break;
      offset = page.highestOffset;
    }
    const end = await ledger.ledgerEnd([scenario.synchronizerId]);
    const reached = end.recordTimes[scenario.synchronizerId] ?? "";
    const synchronizer =
      (await scenario.nodes.ledger(scenario.world.svUnit, { userId: ADMIN_USER }).ledgerEnd([scenario.synchronizerId])).recordTimes[scenario.synchronizerId] ??
      "";
    const state: CollectorState = pruned > 0 ? "pruned-gap" : reached < synchronizer ? "lagging" : "live";
    const sorted = [...held.values()].sort((a, b) => a.header.offset - b.header.offset);
    return { state, held: sorted, coverageStartOffset: pruned > 0 ? pruned + 1 : null };
  } catch (error) {
    if (!(error instanceof NodeError)) throw error;
    const state: CollectorState =
      error.reason === "unauthorized" ? "unauthorized" : error.reason === "unreachable" ? (scenario.intent === "stopped" ? "paused" : "offline") : "error";
    return { state, held: [], coverageStartOffset: null };
  }
}

for (const name of COLLECTOR_SCENARIOS) {
  test(`collector scenario "${name}" ends as expected`, async () => {
    const scenario = await collectorScenario(name);
    const result = await collect(scenario);
    assert.equal(result.state, scenario.expected.state);
    assert.deepEqual(
      result.held.map((update) => update.header.offset),
      scenario.expected.offsets,
    );
    assert.deepEqual(
      result.held.map((update) => update.header.updateId),
      scenario.expected.updateIds,
    );
    assert.equal(result.coverageStartOffset, scenario.expected.coverageStartOffset);
    assert.equal(new Set(scenario.expected.offsets).size, scenario.expected.offsets.length);
  });
}

test("scenarios hold what they say", async () => {
  const clean = await collectorScenario("clean-run");
  assert.ok(clean.expected.offsets.length >= 7, "operator party, alice, and five contracts");
  assert.ok(clean.expected.kinds.includes("transaction"));
  assert.ok((await collectorScenario("topology-events")).expected.kinds.filter((kind) => kind === "topology").length >= 4);
  const reassignment = await collectorScenario("reassignment-events");
  assert.deepEqual(reassignment.expected.kinds.slice(-2), ["reassignment", "reassignment"]);
  const lagging = await collectorScenario("lagging-validator");
  const bankA = await readAll(lagging.world, "bank-a", lagging.actor);
  assert.ok(bankA.length > lagging.expected.offsets.length, "bank-a holds updates bank-b has not processed");
  const pruned = await collectorScenario("pruned-offset");
  assert.equal(pruned.expected.offsets[0], 4);
  await assert.rejects(
    readAll(pruned.world, "bank-a", pruned.actor),
    (error: unknown) => error instanceof NodeError && error.code === "PARTICIPANT_PRUNED_DATA_ACCESSED",
  );
  const duplicate = await collectorScenario("duplicate-delivery");
  const ledger = duplicate.nodes.ledger("bank-a", duplicate.actor);
  const first = await ledger.updatesPage({ afterOffset: 0, maxPageSize: 2, filter: { kind: "any-party" } });
  const second = await ledger.updatesPage({ afterOffset: first.highestOffset, maxPageSize: 2, filter: { kind: "any-party" } });
  assert.equal(second.updates[0]?.header.offset, first.highestOffset, "the second page repeats the last update of the first");
});
