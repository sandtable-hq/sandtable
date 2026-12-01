import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectorStatus, UpdateHeader } from "@sandtable/model";
import { CollectorRegistry } from "../src/index.ts";

function status(unit: string, state: CollectorStatus["state"], source: CollectorStatus["source"] = "updates"): CollectorStatus {
  return { unit, source, state, lastOffset: null, coverageStartOffset: null, recordTimes: {}, error: null };
}

function header(unit: string, offset: number): UpdateHeader {
  return {
    unit,
    offset,
    updateId: `u-${offset}`,
    kind: "transaction",
    synchronizerId: "sync",
    recordTime: "2026-11-30T12:00:00Z",
    commandId: null,
    workflowId: null,
    templates: [],
    witnesses: [],
    paidTrafficCost: null,
  };
}

test("the registry lists what every collector last reported, each report replacing that collector's earlier one", () => {
  const registry = new CollectorRegistry();
  assert.deepEqual(registry.status(), [], "nothing reported is nothing collected");
  const ledger = registry.reporter("ledger/ledger-updates");
  const traffic = registry.reporter("traffic/samples");
  ledger.statuses([status("bank-a", "catching-up"), status("bank-b", "idle")]);
  traffic.statuses([status("bank-a", "live", "traffic")]);
  ledger.statuses([status("bank-a", "live"), status("bank-b", "paused")]);
  assert.deepEqual(
    registry.status().map((item) => [item.unit, item.source, item.state]),
    [
      ["bank-a", "updates", "live"],
      ["bank-b", "updates", "paused"],
      ["bank-a", "traffic", "live"],
    ],
  );

  // A collector started again starts over, and the old report no longer counts.
  const again = registry.reporter("ledger/ledger-updates");
  ledger.statuses([status("bank-a", "error")]);
  assert.deepEqual(
    registry.status().map((item) => item.source),
    ["traffic"],
  );
  again.statuses([status("bank-a", "connecting")]);
  assert.equal(registry.status().at(-1)?.state, "connecting");
  registry.forget("traffic/samples");
  assert.deepEqual(
    registry.status().map((item) => item.state),
    ["connecting"],
  );
});

test("a reported status is copied, so the collector changing its own object later does not change the service", () => {
  const registry = new CollectorRegistry();
  const mine = status("bank-a", "live");
  registry.reporter("ledger/updates").statuses([mine]);
  mine.state = "error";
  mine.recordTimes["sync"] = "2026-11-30T12:00:00Z";
  assert.equal(registry.status()[0]?.state, "live");
  assert.deepEqual(registry.status()[0]?.recordTimes, {});
});

test("headers come from every index, newest first, each offset once, and an index that fails is skipped", () => {
  const logs: string[] = [];
  const registry = new CollectorRegistry((message) => logs.push(message));
  registry.reporter("ledger/updates").headers((query) => [5, 3, 1].map((offset) => header(query.unit, offset)));
  registry.reporter("other/updates").headers((query) => [4, 3].map((offset) => header(query.unit, offset)));
  registry.reporter("broken/updates").headers(() => {
    throw new Error("index gone");
  });
  registry.reporter("silent/updates");
  assert.deepEqual(
    registry.headers({ unit: "bank-a", limit: 4 }).map((item) => [item.unit, item.offset]),
    [
      ["bank-a", 5],
      ["bank-a", 4],
      ["bank-a", 3],
      ["bank-a", 1],
    ],
  );
  assert.equal(registry.headers({ unit: "bank-a", limit: 2 }).length, 2);
  assert.match(logs[0] ?? "", /broken\/updates could not list headers: index gone/);
});
