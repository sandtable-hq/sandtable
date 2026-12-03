import assert from "node:assert/strict";
import { test } from "node:test";
import {
  READER_USER,
  type LedgerApi,
  type NetworkSnapshot,
  type NodeAccess,
  type ServerContext,
  type UnitSnapshot,
  type VisibilityCell,
} from "@sandtable/model";
import { FakeClock, FakeNodeAccess } from "@sandtable/testkit";
import { ledgerRoutes, presentCell, type PrivacyCellReport, type PrivacyRow } from "../shared/index.ts";
import { DEFAULT_COLLECTOR_OPTIONS, UnitCollector } from "./collector.ts";
import { RouteError } from "./errors.ts";
import { createLedgerModule } from "./index.ts";
import { PrivacyGatherer, type PrivacyOptions } from "./privacy.ts";
import { LedgerIndex, type IndexLimits } from "./store.ts";
import { networkSnapshot, unitSnapshot } from "./testing.ts";

const TEMPLATE = "pkg:Main:Asset";

interface TestContext extends ServerContext {
  snapshot: NetworkSnapshot;
  snapshotError: Error | null;
}

function contextOf(nodes: NodeAccess, units: UnitSnapshot[]): TestContext {
  const unused = (): Promise<never> => Promise.reject(new Error("not used by the privacy view"));
  const ctx: TestContext = {
    paths: { specDir: "/work", stateDir: "/work/.sandtable/demo" },
    snapshot: networkSnapshot(units),
    snapshotError: null,
    network: {
      snapshot: async () => {
        if (ctx.snapshotError) throw ctx.snapshotError;
        return ctx.snapshot;
      },
      subscribe: () => () => undefined,
      lock: unused,
      spec: unused,
      state: unused,
      env: unused,
      token: unused,
      change: unused,
    },
    nodes,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: () => {} },
    log: () => {},
  };
  return ctx;
}

// A world of participants: the sv unit "global", bank-a hosting alice, bank-b hosting bob, bank-c
// hosting carol, and validators set up for the unknown cases. Every unit has the reader user except
// bank-locked.
function world(): { nodes: FakeNodeAccess; alice: string; bob: string; carol: string } {
  const nodes = new FakeNodeAccess({ clock: new FakeClock("2026-11-30T12:00:00Z", { stepMs: 1000 }) });
  for (const unit of ["bank-a", "bank-b", "bank-c", "bank-lag", "bank-parked", "bank-locked"]) nodes.addValidator(unit);
  for (const unit of ["global", "bank-a", "bank-b", "bank-c", "bank-lag", "bank-parked"]) nodes.createUser(unit, READER_USER, [{ kind: "readAsAnyParty" }]);
  const alice = nodes.allocate("bank-a", "alice");
  const bob = nodes.allocate("bank-b", "bob");
  const carol = nodes.allocate("bank-c", "carol");
  return { nodes, alice, bob, carol };
}

// Alice on bank-a creates an asset that bob on bank-b observes: a two-party transaction.
function twoParty(nodes: FakeNodeAccess, alice: string, bob: string): string {
  return nodes.submitAs("bank-a", { actAs: [alice], commands: [{ kind: "create", templateId: TEMPLATE, arguments: { issuer: alice, owner: bob } }] }).header
    .updateId;
}

function gatherer(index = new LedgerIndex(), options: Partial<PrivacyOptions> = {}): PrivacyGatherer {
  return new PrivacyGatherer(index, { now: () => Date.parse("2026-11-30T13:00:00Z"), ...options });
}

function cellsOf(row: PrivacyRow): Record<string, VisibilityCell> {
  return Object.fromEntries(row.cells.map((cell) => [cell.unit, cell.cell]));
}

function reportOf(row: PrivacyRow, unit: string): PrivacyCellReport {
  const report = row.cells.find((cell) => cell.unit === unit);
  assert.ok(report, `a cell for ${unit}`);
  return report;
}

function reasonOf(row: PrivacyRow, unit: string): string {
  const cell = reportOf(row, unit).cell;
  assert.equal(cell.kind, "unknown", `${unit} is unknown`);
  return cell.kind === "unknown" ? cell.reason : "";
}

// Fills a unit's index by running its collector against the node until it is live.
async function collect(index: LedgerIndex, nodes: NodeAccess, unit: string, limits?: Partial<IndexLimits>): Promise<void> {
  const ix = index.instance(unit, `${unit}-1`, "2026-11-30T12:00:00Z");
  if (limits) Object.assign(ix.limits, limits);
  const collector = new UnitCollector(ix, nodes, { ...DEFAULT_COLLECTOR_OPTIONS, pageSize: 3 }, { now: () => 0, frontier: () => null, changed: () => {} });
  collector.setPresence({ kind: "active" });
  for (let i = 0; i < 100 && (await collector.step()) === 0; i += 1);
  assert.equal(ix.state, "live", `${unit}'s collector is live`);
}

function ledgerCalls(nodes: FakeNodeAccess, unit: string, method: string): number {
  return nodes.calls.filter((call) => call.api === "ledger" && call.unit === unit && call.method === method).length;
}

test("each cell kind, decided from what each node answers at the time of asking", async () => {
  const { nodes, alice, bob } = world();
  // bank-lag stops observing the synchronizer before the transaction.
  nodes.lag("bank-lag");
  const updateId = twoParty(nodes, alice, bob);
  // A validator that joins after the transaction.
  nodes.addValidator("bank-late");
  nodes.createUser("bank-late", READER_USER, [{ kind: "readAsAnyParty" }]);

  const ctx = contextOf(nodes, [
    unitSnapshot("global"),
    unitSnapshot("bank-a"),
    unitSnapshot("bank-b"),
    unitSnapshot("bank-c"),
    unitSnapshot("bank-late"),
    unitSnapshot("bank-lag"),
    unitSnapshot("bank-parked", { status: "stopped", intent: "stopped" }),
    unitSnapshot("bank-locked"),
    // Not a participant: no column.
    unitSnapshot("private-1", { kind: "synchronizer" }),
  ]);
  const row = await gatherer().row(ctx, updateId, null);

  assert.equal(row.updateId, updateId);
  assert.equal(row.askedAt, "2026-11-30T13:00:00.000Z");
  assert.equal(row.transaction?.source.from, "node");
  assert.equal(row.transaction?.kind, "transaction");
  assert.equal(row.transaction?.synchronizerId, nodes.synchronizerId);
  assert.deepEqual(
    row.cells.map((cell) => cell.unit),
    ["global", "bank-a", "bank-b", "bank-c", "bank-late", "bank-lag", "bank-parked", "bank-locked"],
  );
  const cells = cellsOf(row);
  assert.deepEqual(cells["bank-a"], { kind: "sees", parties: [alice], events: 1 });
  assert.deepEqual(cells["bank-b"], { kind: "sees", parties: [bob], events: 1 });
  assert.deepEqual(cells["bank-c"], { kind: "no-events" });
  assert.deepEqual(cells["global"], { kind: "no-events" });
  assert.deepEqual(cells["bank-late"], { kind: "not-linked-then" });
  assert.match(reasonOf(row, "bank-lag"), /not reached that record time/);
  assert.equal(reasonOf(row, "bank-parked"), "The validator is parked.");
  assert.match(reasonOf(row, "bank-locked"), /refused Sandtable's reader user/);

  // Which events, for whom, and at which offset there.
  const a = reportOf(row, "bank-a");
  assert.deepEqual(
    a.events.map((event) => [event.kind, event.templateId, event.witnesses]),
    [["created", TEMPLATE, [alice]]],
  );
  assert.equal(a.offset, nodes.ledgerEndOf("bank-a"));
  assert.notEqual(reportOf(row, "bank-b").offset, null);
  assert.deepEqual(reportOf(row, "bank-c").events, []);
  // The evidence says how each cell was decided.
  assert.match(reportOf(row, "bank-c").evidence.join(" "), /no update with this id.*offset \d+, so the node has reached that time.*first update/);
  assert.match(reportOf(row, "bank-late").evidence.join(" "), /first update on the synchronizer: offset 1 at/);

  // A stopped unit is not asked. Every node is asked as the reader user.
  assert.equal(nodes.calls.filter((call) => call.unit === "bank-parked").length, 0);
  assert.deepEqual([...new Set(nodes.calls.filter((call) => call.api === "ledger").map((call) => call.actor))], [READER_USER]);
});

test("a fetch-only informee's participant shows no events, worded so it does not claim nothing reached it", async () => {
  const { nodes, alice, bob, carol } = world();
  // Alice exercises a choice that fetches a contract carol keeps. Carol's participant confirms that
  // part, but the Ledger API has no event for a fetch: only bank-a and bank-b get the transaction.
  // The fake cannot model the confirmation itself, so the update is delivered to them alone.
  const updateId = nodes.appendUpdate({
    kind: "transaction",
    witnesses: [],
    units: ["bank-a", "bank-b"],
    events: [
      {
        kind: "exercised",
        eventId: "#rename:0",
        contractId: "00asset",
        templateId: TEMPLATE,
        interfaceId: null,
        choice: "Rename",
        consuming: true,
        actingParties: [alice],
        witnesses: [alice, bob],
        argument: { reference: "00ref" },
        result: "00asset2",
        children: ["#rename:1"],
      },
      {
        kind: "created",
        eventId: "#rename:1",
        contractId: "00asset2",
        templateId: TEMPLATE,
        witnesses: [alice, bob],
        signatories: [alice],
        observers: [bob],
        payload: { issuer: alice, owner: bob },
      },
    ],
  });
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b"), unitSnapshot("bank-c")]);
  const row = await gatherer().row(ctx, updateId, null);
  const cells = cellsOf(row);
  assert.deepEqual(cells["bank-a"], { kind: "sees", parties: [alice], events: 2 });
  assert.deepEqual(cells["bank-b"], { kind: "sees", parties: [bob], events: 2 });
  assert.deepEqual(cells["bank-c"], { kind: "no-events" });
  for (const cell of row.cells) assert.ok(cell.cell.kind !== "sees" || !cell.cell.parties.includes(carol));
  assert.deepEqual(
    reportOf(row, "bank-a").events.map((event) => [event.kind, event.choice]),
    [
      ["exercised", "Rename"],
      ["created", null],
    ],
  );
  assert.match(presentCell(cells["bank-c"] as VisibilityCell).text, /Part of the transaction may still have reached this participant/);
});

test("a node that cannot be reached, or does not answer in time, is unknown and does not hold up the others", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  nodes.setParticipantStatus("bank-c", "down");
  // global answers every question with a promise that never settles.
  const hanging: NodeAccess = {
    ledger: (unit, actor) => {
      const api = nodes.ledger(unit, actor);
      if (unit !== "global") return api;
      const never = (): Promise<never> => new Promise<never>(() => {});
      return { ...api, updateById: never } satisfies LedgerApi;
    },
    validatorApp: (unit) => nodes.validatorApp(unit),
    svApp: () => nodes.svApp(),
    scan: () => nodes.scan(),
  };
  const ctx = contextOf(hanging, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b"), unitSnapshot("bank-c")]);
  const row = await gatherer(new LedgerIndex(), { nodeTimeoutMs: 30 }).row(ctx, updateId, null);
  assert.match(reasonOf(row, "global"), /did not answer within 30 ms/);
  assert.match(reasonOf(row, "bank-c"), /could not be reached/);
  assert.equal(cellsOf(row)["bank-a"]?.kind, "sees");
  assert.equal(cellsOf(row)["bank-b"]?.kind, "sees");
});

test("a question that runs out of time has its request cancelled, not left waiting on the node", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  nodes.hangNext({ api: "ledger", unit: "global", method: "updateById" });
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  const row = await gatherer(new LedgerIndex(), { nodeTimeoutMs: 30 }).row(ctx, updateId, null);
  assert.match(reasonOf(row, "global"), /did not answer within 30 ms/);
  assert.equal(cellsOf(row)["bank-a"]?.kind, "sees");
  assert.equal(nodes.hungCalls, 0, "the hung request was cancelled");
});

test("when the client that asked goes away, every question still waiting is cancelled", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  nodes.hangNext({ api: "ledger", method: "updateById", times: 3 });
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  const client = new AbortController();
  const pending = gatherer(new LedgerIndex(), { nodeTimeoutMs: 60_000 }).row(ctx, updateId, null, client.signal);
  for (let i = 0; i < 20 && nodes.hungCalls < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(nodes.hungCalls, 3);
  client.abort(new Error("the client closed the request"));
  const row = await pending;
  assert.equal(nodes.hungCalls, 0);
  assert.ok(row.cells.every((cell) => cell.cell.kind === "unknown"));
  assert.match(reasonOf(row, "bank-a"), /the client closed the request/);
});

test("UPDATE_NOT_FOUND as an error means not found; any other not-found error is unknown", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  nodes.failNext({ api: "ledger", unit: "bank-c", method: "updateById", reason: "not-found", code: "UPDATE_NOT_FOUND" });
  nodes.failNext({ api: "ledger", unit: "global", method: "updateById", reason: "not-found", message: "404 from a wrong address" });
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-c")]);
  const row = await gatherer().row(ctx, updateId, null);
  assert.deepEqual(cellsOf(row)["bank-c"], { kind: "no-events" });
  assert.match(reasonOf(row, "global"), /404 from a wrong address/);
});

test("the first update comes from the index when it covers the participant's beginning, else from the node, and is remembered", async () => {
  const { nodes, alice, bob } = world();
  const index = new LedgerIndex();
  // bank-c's index covers its history from offset 1. global's index lost its oldest headers.
  await collect(index, nodes, "bank-c");
  await collect(index, nodes, "global", { maxHeaders: 1 });
  assert.equal(index.find("bank-c")?.coveredAfter, 0);
  assert.ok((index.find("global")?.coveredAfter ?? 0) > 0);
  const first = twoParty(nodes, alice, bob);
  const second = twoParty(nodes, alice, bob);
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-c")]);
  const privacy = gatherer(index);

  const pagesBefore = { c: ledgerCalls(nodes, "bank-c", "updatesPage"), sv: ledgerCalls(nodes, "global", "updatesPage") };
  const row = await privacy.row(ctx, first, null);
  assert.deepEqual(cellsOf(row)["bank-c"], { kind: "no-events" });
  assert.deepEqual(cellsOf(row)["global"], { kind: "no-events" });
  assert.match(reportOf(row, "bank-c").evidence.join(" "), /from Sandtable's index/);
  assert.match(reportOf(row, "global").evidence.join(" "), /read from the node/);
  assert.equal(ledgerCalls(nodes, "bank-c", "updatesPage"), pagesBefore.c, "the index answered for bank-c");
  assert.equal(ledgerCalls(nodes, "global", "updatesPage"), pagesBefore.sv + 1, "one page from global's node");

  const again = await privacy.row(ctx, second, null);
  assert.deepEqual(cellsOf(again)["global"], { kind: "no-events" });
  assert.match(reportOf(again, "global").evidence.join(" "), /remembered/);
  assert.equal(ledgerCalls(nodes, "global", "updatesPage"), pagesBefore.sv + 1, "nothing read again");
});

test("after pruning, the first update is unknown unless it was remembered before", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  const ctx = contextOf(nodes, [unitSnapshot("bank-a"), unitSnapshot("bank-c")]);
  const remembering = gatherer();
  assert.deepEqual(cellsOf(await remembering.row(ctx, updateId, null))["bank-c"], { kind: "no-events" });

  // bank-c prunes its first update, which is older than the transaction.
  nodes.prune("bank-c", 1);
  assert.deepEqual(cellsOf(await remembering.row(ctx, updateId, null))["bank-c"], { kind: "no-events" });
  const fresh = await gatherer().row(ctx, updateId, null);
  assert.match(reasonOf(fresh, "bank-c"), /pruned its history up to offset 1/);
});

test("when no running node returns the update, its record time comes from the index", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  const index = new LedgerIndex();
  await collect(index, nodes, "bank-a");
  // Both participants that saw it are parked now.
  const ctx = contextOf(nodes, [
    unitSnapshot("bank-a", { status: "stopped", intent: "stopped" }),
    unitSnapshot("bank-b", { status: "stopped", intent: "stopped" }),
    unitSnapshot("bank-c"),
  ]);
  const row = await gatherer(index).row(ctx, updateId, null);
  assert.deepEqual(row.transaction?.source, { from: "index", unit: "bank-a" });
  assert.deepEqual(cellsOf(row)["bank-c"], { kind: "no-events" });
  assert.equal(reasonOf(row, "bank-a"), "The validator is parked.");

  // Without the index, the record time is not known: nothing can be decided for bank-c.
  const blind = await gatherer().row(ctx, updateId, null);
  assert.equal(blind.transaction, null);
  assert.match(reasonOf(blind, "bank-c"), /record time is not known/);
});

test("an update id that no node holds and the index does not know is not found", async () => {
  const { nodes } = world();
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b")]);
  await assert.rejects(gatherer().row(ctx, "no-such-update", null), (error: unknown) => error instanceof RouteError && error.code === "not-found");
  // With a unit that could not be asked, absence is not established: a row of unknowns, not an error.
  ctx.snapshot = networkSnapshot([unitSnapshot("bank-a"), unitSnapshot("bank-b", { status: "stopped", intent: "stopped" })]);
  const row = await gatherer().row(ctx, "no-such-update", null);
  assert.equal(row.transaction, null);
  assert.deepEqual(
    row.cells.map((cell) => cell.cell.kind),
    ["unknown", "unknown"],
  );
});

test("when the network status cannot be read, every unit of the last snapshot is asked", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  const ctx = contextOf(nodes, []);
  ctx.snapshotError = new Error("Docker is not running");
  const last = networkSnapshot([unitSnapshot("bank-a"), unitSnapshot("bank-c", { status: "stopped", intent: "stopped" })]);
  const row = await gatherer().row(ctx, updateId, last);
  // The last snapshot said bank-c was parked, but that may be stale: its node is asked, and answers.
  assert.deepEqual(cellsOf(row)["bank-c"], { kind: "no-events" });
  await assert.rejects(gatherer().row(ctx, updateId, null), (error: unknown) => error instanceof RouteError && error.code === "internal");
});

test("the route answers GET /api/ledger/privacy/updates/:updateId with the row", async () => {
  const { nodes, alice, bob } = world();
  const updateId = twoParty(nodes, alice, bob);
  const module = createLedgerModule({ now: () => Date.parse("2026-11-30T13:00:00Z") });
  const route = module.routes.find((r) => r.method === ledgerRoutes.privacy.method && r.path === ledgerRoutes.privacy.path);
  assert.ok(route, "the privacy route is registered");
  assert.equal(route.body, undefined);
  const ctx = contextOf(nodes, [unitSnapshot("global"), unitSnapshot("bank-a"), unitSnapshot("bank-b"), unitSnapshot("bank-c")]);
  const row = (await route.handle({ params: { updateId }, body: undefined, query: {}, signal: new AbortController().signal }, ctx)) as PrivacyRow;
  assert.deepEqual(
    row.cells.map((cell) => [cell.unit, cell.cell.kind]),
    [
      ["global", "no-events"],
      ["bank-a", "sees"],
      ["bank-b", "sees"],
      ["bank-c", "no-events"],
    ],
  );
  assert.equal(row.askedAt, "2026-11-30T13:00:00.000Z");
  // The response is plain JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(row)), row);
});
