import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectorReport, CollectorStatus, HeaderQuery, UpdateHeader } from "@sandtable/model";
import { LEDGER_TOPICS, type LedgerCollectorStatus, type LiveBatch } from "../shared/index.ts";
import { DEFAULT_COLLECTOR_OPTIONS } from "./collector.ts";
import { createLedgerModule } from "./index.ts";
import { LedgerIndex } from "./store.ts";
import { CollectorSupervisor, DEFAULT_SUPERVISOR_OPTIONS, listStatuses, MAX_LIVE_BATCH } from "./supervisor.ts";
import { FakeContext, makeUpdate, unitSnapshot } from "./testing.ts";

function supervisorFor(ctx: FakeContext, index = new LedgerIndex()): CollectorSupervisor {
  return new CollectorSupervisor(ctx, index, { ...DEFAULT_SUPERVISOR_OPTIONS, publishMs: 0 });
}

// A report that keeps what the collector last said, as the daemon's collector service does.
class RecordingReport implements CollectorReport {
  reported: CollectorStatus[][] = [];
  source: ((query: HeaderQuery) => UpdateHeader[]) | null = null;
  statuses(statuses: readonly CollectorStatus[]): void {
    this.reported.push([...statuses]);
  }
  headers(source: (query: HeaderQuery) => UpdateHeader[]): void {
    this.source = source;
  }
  get last(): CollectorStatus[] {
    return this.reported.at(-1) ?? [];
  }
}

const FAST = { publishMs: 0, collector: { ...DEFAULT_COLLECTOR_OPTIONS, pollMs: 5, idleMs: 5 } };

function lastPublished(ctx: FakeContext): LedgerCollectorStatus[] {
  const event = ctx.published.filter((e) => e.topic === LEDGER_TOPICS.collectors).pop();
  assert.ok(event, "statuses were published");
  return event.data as LedgerCollectorStatus[];
}

test("a collector per participant unit instance; synchronizer units and units not created yet get none", () => {
  const ctx = new FakeContext([
    unitSnapshot("global"),
    unitSnapshot("bank-a"),
    unitSnapshot("private-1", { kind: "synchronizer" }),
    unitSnapshot("bank-b", { status: "absent", instanceId: null }),
  ]);
  const index = new LedgerIndex();
  const supervisor = supervisorFor(ctx, index);
  supervisor.apply(ctx.snapshot);
  assert.ok(supervisor.collector("global"));
  assert.ok(supervisor.collector("bank-a"));
  assert.equal(supervisor.collector("private-1"), null);
  assert.equal(supervisor.collector("bank-b"), null);
  const statuses = lastPublished(ctx);
  assert.deepEqual(
    statuses.map((s) => [s.unit, s.state]),
    [
      ["global", "idle"],
      ["bank-a", "idle"],
      ["bank-b", "idle"],
    ],
  );
  assert.equal(statuses[2]?.detail, "The unit is absent.");
});

test("a removed unit's collector stops and its headers stay, labeled departed", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  ctx.nodes.add("bank-a").add(makeUpdate(1));
  const index = new LedgerIndex();
  const supervisor = supervisorFor(ctx, index);
  supervisor.apply(ctx.snapshot);
  await supervisor.collector("bank-a")?.step();
  assert.equal(index.find("bank-a")?.state, "live");

  ctx.setUnits([]);
  supervisor.apply(ctx.snapshot);
  assert.equal(supervisor.collector("bank-a"), null);
  const status = lastPublished(ctx).find((s) => s.unit === "bank-a");
  assert.equal(status?.departed, true);
  assert.equal(status?.state, "paused");
  assert.equal(status?.headerCount, 1);
  assert.equal(status?.detail, "The unit was removed.");
});

test("re-adding a unit under the same id starts a new index for the new instance", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a", { instanceId: "a1" })]);
  ctx.nodes.add("bank-a").add(makeUpdate(1));
  const index = new LedgerIndex();
  const supervisor = supervisorFor(ctx, index);
  supervisor.apply(ctx.snapshot);
  await supervisor.collector("bank-a")?.step();

  ctx.setUnits([unitSnapshot("bank-a", { instanceId: "a2" })]);
  supervisor.apply(ctx.snapshot);
  assert.equal(supervisor.collector("bank-a")?.index.instanceId, "a2");
  assert.equal(supervisor.collector("bank-a")?.index.count, 0);
  assert.deepEqual(
    index.statuses().map((s) => [s.instanceId, s.departed]),
    [
      ["a2", false],
      ["a1", true],
    ],
  );
});

test("when the network cannot be read, collectors keep their units", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  ctx.nodes.add("bank-a");
  const supervisor = supervisorFor(ctx);
  assert.equal(await supervisor.reconcile(), true);
  ctx.snapshotError = new Error("Docker is not running");
  assert.equal(await supervisor.reconcile(), false);
  assert.equal(await supervisor.reconcile(), false);
  assert.ok(supervisor.collector("bank-a"), "an unknown network is not an empty one");
  assert.equal(ctx.logs.length, 1, "logged once while it keeps failing");
});

test("a stopped unit's collector reports paused", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a", { status: "stopped", intent: "stopped" })]);
  const ledger = ctx.nodes.add("bank-a");
  const supervisor = supervisorFor(ctx);
  supervisor.apply(ctx.snapshot);
  await supervisor.collector("bank-a")?.step();
  assert.equal(lastPublished(ctx)[0]?.state, "paused");
  assert.equal(ledger.calls.length, 0);
});

test("listStatuses without a snapshot lists what the index knows", () => {
  const index = new LedgerIndex();
  index.instance("bank-a", "a1", "2026-11-30T12:00:00.000Z");
  assert.deepEqual(
    listStatuses(index, null).map((s) => s.unit),
    ["bank-a"],
  );
});

test("the module's collector runs until its signal aborts, and resumes from the index when started again", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  const ledger = ctx.nodes.add("bank-a");
  ledger.add(makeUpdate(1), makeUpdate(2));
  const module = createLedgerModule(FAST);
  const collector = module.collectors?.[0];
  assert.equal(collector?.name, "ledger-updates");

  const first = new AbortController();
  await collector?.start(ctx, first.signal, new RecordingReport());
  await waitFor(() => module.index.find("bank-a")?.state === "live");
  first.abort();
  assert.equal(module.index.find("bank-a")?.state, "paused");
  assert.equal(module.index.find("bank-a")?.detail, "Collection stopped with the network.");

  ledger.add(makeUpdate(3));
  const second = new AbortController();
  await collector?.start(ctx, second.signal, new RecordingReport());
  await waitFor(() => module.index.find("bank-a")?.count === 3 && module.index.find("bank-a")?.state === "live");
  second.abort();
  const afterOffsets = ledger.callsOf("updatesPage").map((c) => (c as { afterOffset: number }).afterOffset);
  assert.equal(afterOffsets.filter((o) => o === 0).length, 1, "the second run did not start over");
});

test("the collectors follow the network the daemon delivers, without reading it on an interval", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  ctx.nodes.add("bank-a").add(makeUpdate(1));
  ctx.nodes.add("bank-b").add(makeUpdate(1), makeUpdate(2));
  const module = createLedgerModule(FAST);
  const stop = new AbortController();
  await module.collectors?.[0]?.start(ctx, stop.signal, new RecordingReport());
  assert.equal(ctx.subscribers, 1);
  await waitFor(() => module.index.find("bank-a")?.state === "live");

  // A unit joins: the next snapshot the daemon delivers starts its collector.
  ctx.setUnits([unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  await waitFor(() => module.index.find("bank-b")?.count === 2);
  // Parked: its collector pauses and stops asking the node.
  ctx.setUnits([unitSnapshot("bank-a"), unitSnapshot("bank-b", { status: "stopped", intent: "stopped" })]);
  await waitFor(() => module.index.find("bank-b")?.state === "paused");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(ctx.snapshotReads, 1, "read once when started, then only followed");

  stop.abort();
  assert.equal(ctx.subscribers, 0, "unsubscribed when collection stops");
  ctx.setUnits([unitSnapshot("bank-a"), unitSnapshot("bank-b"), unitSnapshot("bank-c")]);
  assert.equal(module.index.find("bank-c"), null);
});

test("a snapshot read when starting does not undo a newer one the daemon delivered meanwhile", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  ctx.nodes.add("bank-a");
  ctx.nodes.add("bank-b");
  const index = new LedgerIndex();
  const supervisor = supervisorFor(ctx, index);
  const stale = ctx.snapshot;
  // The read answers with the old snapshot after the subscription delivered a newer one.
  ctx.network.snapshot = async () => {
    ctx.setUnits([unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
    return stale;
  };
  const stop = new AbortController();
  await supervisor.start(stop.signal);
  assert.ok(supervisor.collector("bank-b"), "the newer snapshot stands");
  stop.abort();
});

test("statuses and the index are reported into the daemon's collector service; departed instances are not", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  ctx.nodes.add("bank-a").add(makeUpdate(1), makeUpdate(2));
  ctx.nodes.add("bank-b");
  const module = createLedgerModule(FAST);
  const report = new RecordingReport();
  const stop = new AbortController();
  await module.collectors?.[0]?.start(ctx, stop.signal, report);
  await waitFor(() => report.last.some((status) => status.unit === "bank-a" && status.state === "live" && status.lastOffset === 2));
  assert.deepEqual(Object.keys(report.last[0] ?? {}).sort(), ["coverageStartOffset", "error", "lastOffset", "recordTimes", "source", "state", "unit"]);
  assert.deepEqual(
    report.source?.({ unit: "bank-a", limit: 10 }).map((header) => header.offset),
    [2, 1],
  );

  ctx.setUnits([unitSnapshot("bank-a")]);
  await waitFor(() => !report.last.some((status) => status.unit === "bank-b"));
  assert.ok(
    lastPublished(ctx).some((status) => status.unit === "bank-b" && status.departed),
    "the feature's own list keeps it",
  );
  stop.abort();
  assert.ok(report.last.every((status) => status.state === "paused"));
});

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test("updates a live collector stores are published as they arrive; history read while catching up is not", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a")]);
  const ledger = ctx.nodes.add("bank-a");
  ledger.add(makeUpdate(1), makeUpdate(2));
  const index = new LedgerIndex();
  const supervisor = supervisorFor(ctx, index);
  supervisor.apply(ctx.snapshot);
  const collector = supervisor.collector("bank-a")!;
  await collector.step();
  assert.equal(index.find("bank-a")?.state, "live");
  const batches = () => ctx.published.filter((e) => e.topic === LEDGER_TOPICS.updates).map((e) => e.data as LiveBatch);
  assert.deepEqual(batches(), [], "the first read is history");

  ledger.add(makeUpdate(3), makeUpdate(4));
  await collector.step();
  assert.deepEqual(
    batches().map((batch) => [batch.unit, batch.instanceId, batch.headers.map((h) => h.offset), batch.dropped]),
    [["bank-a", "bank-a-1", [3, 4], 0]],
  );
  // The batch comes before the statuses that count it.
  const topics = ctx.published.map((e) => e.topic);
  assert.ok(topics.lastIndexOf(LEDGER_TOPICS.updates) < topics.lastIndexOf(LEDGER_TOPICS.collectors));

  // Delivered twice: published once.
  ledger.pageHook = (page) => ({ ...page, updates: [...page.updates, ...page.updates] });
  ledger.add(makeUpdate(5));
  await collector.step();
  assert.deepEqual(
    batches()
      .at(-1)
      ?.headers.map((h) => h.offset),
    [5],
  );
  ledger.pageHook = null;

  // More than a batch holds: the newest are kept and the rest counted.
  for (let offset = 6; offset < 6 + MAX_LIVE_BATCH + 20; offset += 1) ledger.add(makeUpdate(offset));
  for (let i = 0; i < 10 && (await collector.step()) === 0; i += 1);
  const big = batches().slice(2);
  const sent = big.reduce((n, batch) => n + batch.headers.length, 0);
  const dropped = big.reduce((n, batch) => n + batch.dropped, 0);
  assert.equal(sent + dropped, MAX_LIVE_BATCH + 20);
  assert.ok(big.every((batch) => batch.headers.length <= MAX_LIVE_BATCH));
});
