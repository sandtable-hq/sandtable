// The update collector against a scripted Ledger API, through the fixture scenarios of PLAN.md
// section 8.6 that apply before reassignments and topology events exist: clean run, reconnect in
// the middle of a page, duplicate delivery, unit stopped, unauthorized, pruned offset, and a
// validator that lags.

import assert from "node:assert/strict";
import { test } from "node:test";
import { COLLECTOR_STATES, NodeError, OBSERVED_STATUSES, SANDTABLE_USERS, type CollectorState, type UnitSnapshot } from "@sandtable/model";
import { DEFAULT_COLLECTOR_OPTIONS, headerOf, presenceOf, READER, UnitCollector, type CollectorOptions } from "./collector.ts";
import { LedgerIndex, type UnitIndex } from "./store.ts";
import { CollectorSupervisor, DEFAULT_SUPERVISOR_OPTIONS } from "./supervisor.ts";
import { ALICE, at, BOB, FakeContext, FakeLedger, FakeNodes, makeUpdate, SYNC, T0, unitSnapshot } from "./testing.ts";

interface Rig {
  index: UnitIndex;
  ledger: FakeLedger;
  nodes: FakeNodes;
  collector: UnitCollector;
  states: CollectorState[];
  clock: { now: number };
}

function rig(options: Partial<CollectorOptions> = {}, ledger = new FakeLedger()): Rig {
  const index = new LedgerIndex().instance("bank-a", "bank-a-1", at(T0));
  const nodes = new FakeNodes();
  nodes.add("bank-a", ledger);
  const clock = { now: T0 + 3_600_000 };
  const states: CollectorState[] = [];
  const collector = new UnitCollector(
    index,
    nodes,
    { ...DEFAULT_COLLECTOR_OPTIONS, pageSize: 3, ...options },
    {
      now: () => clock.now,
      frontier: () => null,
      changed: (ix) => {
        if (states[states.length - 1] !== ix.state) states.push(ix.state);
      },
    },
  );
  collector.setPresence({ kind: "active" });
  return { index, ledger, nodes, collector, states, clock };
}

// Steps until the collector waits for a poll, or gives up.
async function untilLive(collector: UnitCollector, max = 20): Promise<number> {
  for (let i = 0; i < max; i += 1) {
    const delay = await collector.step();
    if (delay > 0) return delay;
  }
  throw new Error("the collector did not settle");
}

function storedOffsets(index: UnitIndex): number[] {
  return index
    .page({ before: null, limit: 10_000, party: null })
    .headers.map((h) => h.offset)
    .reverse();
}

const OFFSETS = [1, 2, 4, 5, 7, 8, 10];

test("the reader user is one Sandtable creates on every participant", () => {
  assert.ok(SANDTABLE_USERS.includes(READER.userId));
});

test("clean run: reads every update once, records the record time per synchronizer, then polls", async () => {
  const r = rig();
  r.ledger.add(...OFFSETS.map((offset) => makeUpdate(offset)));
  r.ledger.recordTimes[SYNC] = at(T0 + 10_000);

  assert.equal(await r.collector.step(), 0, "a full page continues at once");
  assert.equal(r.index.state, "catching-up");
  const delay = await untilLive(r.collector);
  assert.equal(delay, DEFAULT_COLLECTOR_OPTIONS.pollMs);

  const status = r.index.status();
  assert.equal(status.state, "live");
  assert.equal(status.error, null);
  assert.equal(status.lastOffset, 10);
  assert.equal(status.coverageStartOffset, 1);
  assert.equal(status.headerCount, OFFSETS.length);
  assert.equal(status.ledgerEndOffset, 10);
  assert.deepEqual(status.recordTimes, { [SYNC]: at(T0 + 10_000) });
  assert.deepEqual(storedOffsets(r.index), OFFSETS);
  assert.deepEqual(r.states, ["connecting", "catching-up", "live"]);
  // Pages continue from the last offset stored, and every read is as the reader user.
  assert.deepEqual(
    r.ledger.callsOf("updatesPage").map((c) => (c as { afterOffset: number }).afterOffset),
    [0, 4, 8],
  );
  assert.deepEqual(r.ledger.callsOf("ledgerEnd"), [[SYNC]]);
  assert.ok(r.nodes.actors.every((a) => a.userId === "st-reader"));
  assert.ok(r.ledger.callsOf("updatesPage").every((c) => (c as { filter: { kind: string } }).filter.kind === "any-party"));

  // New updates arrive and are picked up from where it stopped.
  r.ledger.add(makeUpdate(12), makeUpdate(13));
  await untilLive(r.collector);
  assert.deepEqual(storedOffsets(r.index), [...OFFSETS, 12, 13]);
  assert.equal(r.index.state, "live");
});

test("headers keep the unit, and the templates and witnesses of every event", () => {
  const update = makeUpdate(3, { parties: [ALICE, BOB] });
  const bare = { ...update, header: { ...update.header, templates: [], witnesses: [] } };
  const header = headerOf("bank-b", bare);
  assert.equal(header.unit, "bank-b");
  assert.deepEqual(header.templates, ["pkg1:Main:Iou"]);
  assert.deepEqual(header.witnesses.sort(), [ALICE, BOB].sort());
});

test("reconnect in the middle of a page: the page is read again, with nothing lost or stored twice", async () => {
  const r = rig();
  r.ledger.add(...OFFSETS.map((offset) => makeUpdate(offset)));
  assert.equal(await r.collector.step(), 0);

  // The connection drops while the second page is read.
  r.ledger.failNext("updatesPage", new NodeError("unreachable", "connection reset by peer"));
  const delay = await r.collector.step();
  assert.equal(delay, DEFAULT_COLLECTOR_OPTIONS.backoffMinMs);
  assert.equal(r.index.state, "offline");
  assert.match(r.index.error ?? "", /connection reset/);
  // Nothing is claimed beyond what was stored.
  assert.equal(r.index.readUpTo, 4);

  await untilLive(r.collector);
  assert.deepEqual(storedOffsets(r.index), OFFSETS);
  assert.equal(r.index.error, null);
  assert.deepEqual(r.states, ["connecting", "catching-up", "offline", "connecting", "catching-up", "live"]);
  // The page that failed was asked for again from the same offset.
  assert.deepEqual(
    r.ledger.callsOf("updatesPage").map((c) => (c as { afterOffset: number }).afterOffset),
    [0, 4, 4, 8],
  );
});

test("a failure after a page was stored resumes from the new offset, and the wait doubles per failure", async () => {
  const r = rig({ pageSize: 10 });
  r.ledger.add(...OFFSETS.map((offset) => makeUpdate(offset)));
  r.ledger.failNext("ledgerEnd", new NodeError("unreachable", "timeout"), 2);
  assert.equal(await r.collector.step(), 500);
  assert.equal(r.index.readUpTo, 10, "the page itself was stored");
  assert.equal(await r.collector.step(), 1000);
  await untilLive(r.collector);
  assert.deepEqual(storedOffsets(r.index), OFFSETS);
  assert.deepEqual(
    r.ledger.callsOf("updatesPage").map((c) => (c as { afterOffset: number }).afterOffset),
    [0, 10, 10],
  );
});

test("duplicate delivery: overlapping and repeated updates are stored once", async () => {
  const r = rig();
  r.ledger.add(...OFFSETS.map((offset) => makeUpdate(offset)));
  // Every page starts again with the update before it and repeats its own first update.
  r.ledger.pageHook = (page, input) => {
    const previous = r.ledger.updates.filter((u) => u.header.offset <= input.afterOffset).slice(-1);
    return { ...page, updates: [...previous, ...page.updates, ...page.updates.slice(0, 1)] };
  };
  await untilLive(r.collector);
  assert.deepEqual(storedOffsets(r.index), OFFSETS);
  assert.equal(r.index.count, OFFSETS.length);
});

test("unit stopped: the collector pauses without asking the node, then resumes where it stopped", async () => {
  const r = rig();
  r.ledger.add(makeUpdate(1), makeUpdate(2));
  await untilLive(r.collector);
  const calls = r.ledger.calls.length;

  r.collector.setPresence(presenceOf(unitSnapshot("bank-a", { status: "stopped", intent: "stopped" })));
  assert.equal(await r.collector.step(), DEFAULT_COLLECTOR_OPTIONS.idleMs);
  assert.equal(r.index.state, "paused");
  assert.equal(r.index.detail, "The validator is parked.");
  assert.equal(r.ledger.calls.length, calls, "a stopped unit is not asked");
  // What was read stays, with the state saying it is as of the last read.
  assert.deepEqual(storedOffsets(r.index), [1, 2]);

  r.ledger.add(makeUpdate(3));
  r.collector.setPresence({ kind: "active" });
  await untilLive(r.collector);
  assert.equal(r.index.state, "live");
  assert.deepEqual(storedOffsets(r.index), [1, 2, 3]);
  const afterResume = r.ledger.callsOf("updatesPage").slice(-1)[0] as { afterOffset: number };
  assert.equal(afterResume.afterOffset, 2);
});

test("a unit that is restarting or interrupted is reported offline without asking the node", async () => {
  const r = rig();
  r.collector.setPresence(presenceOf(unitSnapshot("bank-a", { activity: "restarting" })));
  await r.collector.step();
  assert.equal(r.index.state, "offline");
  assert.match(r.index.error ?? "", /restarting/);
  assert.equal(r.ledger.calls.length, 0);
});

test("unauthorized: reported as such, and what was stored is kept, not dropped", async () => {
  const r = rig();
  r.ledger.add(makeUpdate(1), makeUpdate(2));
  await untilLive(r.collector);
  r.ledger.add(makeUpdate(3));
  r.ledger.failNext("updatesPage", new NodeError("unauthorized", "the user st-reader has no right to read as any party", "PERMISSION_DENIED"));
  assert.ok((await r.collector.step()) > 0);
  const status = r.index.status();
  assert.equal(status.state, "unauthorized");
  assert.match(status.error ?? "", /PERMISSION_DENIED/);
  assert.equal(status.headerCount, 2);
  assert.equal(status.lastOffset, 2);

  await untilLive(r.collector);
  assert.equal(r.index.state, "live");
  assert.deepEqual(storedOffsets(r.index), [1, 2, 3]);
});

test("any other failure is an error, never an empty ledger", async () => {
  const r = rig();
  r.ledger.failNext("updatesPage", new TypeError("cannot read the page"));
  await r.collector.step();
  assert.equal(r.index.state, "error");
  assert.equal(r.index.readUpTo, null, "nothing is claimed as read");
  assert.equal(r.index.status().lastOffset, null);
});

test("pruned offset: the collector reports the gap and continues after it", async () => {
  const r = rig();
  r.ledger.add(...[1, 2, 3, 4, 5].map((offset) => makeUpdate(offset)));
  await untilLive(r.collector);
  assert.equal(r.index.readUpTo, 5);

  // While nobody read, the node received more updates and pruned up to offset 20.
  r.ledger.add(...[12, 18, 21, 22, 23, 25].map((offset) => makeUpdate(offset)));
  r.ledger.prune(20);

  assert.equal(await r.collector.step(), 0);
  assert.equal(r.index.state, "pruned-gap");
  assert.deepEqual(r.index.prunedGap, { fromOffset: 6, toOffset: 20 });
  assert.match(r.index.detail ?? "", /pruned offsets 6 to 20/);

  await untilLive(r.collector);
  const status = r.index.status();
  assert.equal(status.state, "live");
  assert.deepEqual(status.prunedGap, { fromOffset: 6, toOffset: 20 });
  // The index covers one range without a hole: it starts after the gap.
  assert.deepEqual(storedOffsets(r.index), [21, 22, 23, 25]);
  assert.equal(status.coverageStartOffset, 21);
  assert.equal(r.index.coveredAfter, 20);
});

test("a fresh collector on a pruned node starts after the pruning offset and reports the gap", async () => {
  const r = rig();
  r.ledger.add(...[1, 2, 30, 31, 32, 33].map((offset) => makeUpdate(offset)));
  r.ledger.prune(29);
  assert.equal(await r.collector.step(), 0);
  assert.equal(r.index.state, "pruned-gap");
  await untilLive(r.collector);
  assert.equal(r.index.state, "live");
  assert.deepEqual(r.index.prunedGap, { fromOffset: 1, toOffset: 29 });
  assert.deepEqual(storedOffsets(r.index), [30, 31, 32, 33]);
  assert.equal(r.index.coveredAfter, 29);
  // The pruned offset is read first, so no read below it is attempted.
  assert.equal(r.ledger.calls[0]?.method, "latestPrunedOffset");
  assert.equal((r.ledger.callsOf("updatesPage")[0] as { afterOffset: number }).afterOffset, 29);
});

test("an unpruned node is read from the start", async () => {
  const r = rig();
  r.ledger.add(makeUpdate(1));
  await untilLive(r.collector);
  assert.equal(r.index.prunedGap, null);
  assert.equal(r.index.coveredAfter, 0);
});

test("pruning while the unit was stopped is found when the collector reconnects, without a failed read", async () => {
  const r = rig();
  r.ledger.add(...[1, 2, 3].map((offset) => makeUpdate(offset)));
  await untilLive(r.collector);
  r.collector.setPresence({ kind: "paused", reason: "The validator is parked." });
  await r.collector.step();

  r.ledger.add(makeUpdate(9), makeUpdate(11));
  r.ledger.prune(10);
  r.collector.setPresence({ kind: "active" });
  await untilLive(r.collector);
  assert.equal(r.index.state, "live");
  assert.deepEqual(r.index.prunedGap, { fromOffset: 4, toOffset: 10 });
  assert.deepEqual(storedOffsets(r.index), [11]);
  assert.deepEqual(
    r.ledger.callsOf("updatesPage").map((c) => (c as { afterOffset: number }).afterOffset),
    [0, 3, 10],
  );
});

test("a lagging validator: up to date with its node, but its node is behind the network", async () => {
  const ctx = new FakeContext([unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  const a = ctx.nodes.add("bank-a");
  const b = ctx.nodes.add("bank-b");
  a.add(makeUpdate(1));
  b.add(makeUpdate(1));
  a.recordTimes[SYNC] = at(T0 + 300_000);
  b.recordTimes[SYNC] = at(T0 + 300_000 - 120_000);
  const index = new LedgerIndex();
  const supervisor = new CollectorSupervisor(ctx, index, {
    ...DEFAULT_SUPERVISOR_OPTIONS,
    publishMs: 0,
    collector: { ...DEFAULT_COLLECTOR_OPTIONS, lagThresholdMs: 60_000 },
  });
  supervisor.apply(ctx.snapshot);
  const collectorA = supervisor.collector("bank-a") as UnitCollector;
  const collectorB = supervisor.collector("bank-b") as UnitCollector;
  await untilLive(collectorA);
  await untilLive(collectorB);
  await untilLive(collectorA);

  assert.equal(collectorA.index.state, "live");
  assert.equal(collectorB.index.state, "lagging");
  assert.match(collectorB.index.detail ?? "", /120 s behind on global-domain/);

  // The node catches up.
  b.recordTimes[SYNC] = a.recordTimes[SYNC] as string;
  await untilLive(collectorB);
  assert.equal(collectorB.index.state, "live");
  assert.equal(collectorB.index.detail, null);
});

test("every observed status maps to whether the collector reads", () => {
  const expected: Record<string, string> = {
    absent: "idle",
    creating: "idle",
    joining: "idle",
    removing: "away",
    running: "active",
    degraded: "active",
    stopped: "paused",
    interrupted: "away",
    failed: "active",
    orphaned: "active",
    stray: "active",
    departed: "away",
    unknown: "active",
  };
  for (const status of OBSERVED_STATUSES) {
    const unit: UnitSnapshot = unitSnapshot("bank-a", { status });
    assert.equal(presenceOf(unit).kind, expected[status], status);
  }
});

test("collector states are the model's", () => {
  const used: CollectorState[] = ["idle", "connecting", "catching-up", "live", "lagging", "paused", "offline", "unauthorized", "pruned-gap", "error"];
  assert.deepEqual([...COLLECTOR_STATES].sort(), [...used].sort());
});

test("an offline validator is still read: its node answers, it only sees no new transactions", () => {
  const offline = { ...unitSnapshot("bank-a"), status: "stopped" as const, intent: "offline" as const };
  assert.deepEqual(presenceOf(offline), { kind: "active" });
  const parked = { ...unitSnapshot("bank-a"), status: "stopped" as const, intent: "stopped" as const };
  assert.equal(presenceOf(parked).kind, "paused");
});
