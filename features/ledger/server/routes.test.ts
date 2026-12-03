import assert from "node:assert/strict";
import { test } from "node:test";
import { API_ERROR_STATUS, NodeError, type RegisteredRoute, type RouteDef } from "@sandtable/model";
import {
  ledgerRoutes,
  type ActiveContractsPage,
  type LedgerCollectorStatus,
  type LiveSnapshot,
  type UpdateLookup,
  type UpdatePage,
  type WorkflowLabel,
} from "../shared/index.ts";
import { DEFAULT_COLLECTOR_OPTIONS, UnitCollector } from "./collector.ts";
import { RouteError } from "./errors.ts";
import ledger, { createLedgerModule, type LedgerServerModule } from "./index.ts";
import { mergeLabels } from "./routes.ts";
import { ALICE, at, BOB, DSO, FakeContext, makeUpdate, SYNC, T0, unitSnapshot, type FakeLedger } from "./testing.ts";
import type { WorkflowMatches, WorkflowMatching } from "./workflows.ts";

function find(module: LedgerServerModule, def: RouteDef<unknown, unknown, unknown>): RegisteredRoute {
  const found = module.routes.find((r) => r.method === def.method && r.path === def.path);
  assert.ok(found, `${def.method} ${def.path} is registered`);
  return found;
}

// Calls a route the way the daemon does: the body is validated with the route's schema first.
async function call<Response>(
  module: LedgerServerModule,
  ctx: FakeContext,
  def: RouteDef<unknown, unknown, Response>,
  params: Record<string, string>,
  body?: unknown,
  query: Record<string, string> = {},
): Promise<Response> {
  const route = find(module, def);
  const parsed = route.body ? route.body.parse(body) : undefined;
  return (await route.handle({ params, body: parsed, query, signal: new AbortController().signal }, ctx)) as Response;
}

async function rejects(promise: Promise<unknown>, code: string, pattern?: RegExp): Promise<RouteError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof RouteError, `a RouteError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (pattern) assert.match(error.message, pattern);
    return error;
  }
  assert.fail("expected the route to fail");
}

// Fills the index of a unit by running its collector against its fake ledger until it is live.
async function collect(module: LedgerServerModule, ctx: FakeContext, unit: string): Promise<void> {
  const snapshot = ctx.snapshot.units.find((u) => u.id === unit);
  assert.ok(snapshot?.instanceId);
  const index = module.index.instance(unit, snapshot.instanceId, at(T0));
  const collector = new UnitCollector(
    index,
    ctx.nodes,
    { ...DEFAULT_COLLECTOR_OPTIONS, pageSize: 4 },
    { now: () => T0, frontier: () => null, changed: () => {} },
  );
  collector.setPresence({ kind: "active" });
  for (let i = 0; i < 50 && (await collector.step()) === 0; i += 1);
}

function network(workflows?: WorkflowMatching): { module: LedgerServerModule; ctx: FakeContext; a: FakeLedger; b: FakeLedger; sv: FakeLedger } {
  const module = createLedgerModule({ limits: { maxHeaders: 6 }, ...(workflows ? { workflows } : {}) });
  const ctx = new FakeContext([
    unitSnapshot("global"),
    unitSnapshot("bank-a"),
    unitSnapshot("bank-b"),
    unitSnapshot("bank-c", { status: "stopped", intent: "stopped" }),
    unitSnapshot("private-1", { kind: "synchronizer" }),
  ]);
  const a = ctx.nodes.add("bank-a");
  const b = ctx.nodes.add("bank-b");
  const sv = ctx.nodes.add("global");
  ctx.nodes.add("bank-c");
  // bank-a: ten updates. Offsets 2, 5, and 8 are shared with bank-b, 9 with the SV.
  for (let offset = 1; offset <= 10; offset += 1) {
    const parties = offset % 3 === 2 ? [ALICE, BOB] : offset === 9 ? [ALICE, DSO] : [ALICE];
    a.add(makeUpdate(offset, { parties, updateId: `tx-${offset}` }));
  }
  b.add(makeUpdate(3, { parties: [ALICE, BOB], updateId: "tx-2" }), makeUpdate(4, { parties: [ALICE, BOB], updateId: "tx-5" }));
  sv.add(makeUpdate(40, { parties: [ALICE, DSO], updateId: "tx-9" }));
  return { module, ctx, a, b, sv };
}

test("the default export is the ledger module with its routes under /api/ledger", () => {
  assert.equal(ledger.name, "ledger");
  assert.equal(ledger.routes.length, Object.keys(ledgerRoutes).length);
  for (const route of ledger.routes) assert.ok(route.path.startsWith("/api/ledger/"), route.path);
  for (const def of Object.values(ledgerRoutes)) find(ledger, def);
  assert.deepEqual(
    ledger.collectors?.map((c) => c.name),
    ["ledger-updates"],
  );
});

test("collectors: one status per participant unit, idle where nothing is collected yet", async () => {
  const { module, ctx } = network();
  await collect(module, ctx, "bank-a");
  const statuses = await call<LedgerCollectorStatus[]>(module, ctx, ledgerRoutes.collectors, {});
  assert.deepEqual(
    statuses.map((s) => [s.unit, s.state]),
    [
      ["global", "idle"],
      ["bank-a", "live"],
      ["bank-b", "idle"],
      ["bank-c", "idle"],
    ],
  );
  assert.equal(statuses.find((s) => s.unit === "bank-c")?.detail, "The validator is parked.");

  // The network status cannot be read: the index still answers.
  ctx.snapshotError = new Error("Docker is not running");
  const known = await call<LedgerCollectorStatus[]>(module, ctx, ledgerRoutes.collectors, {});
  assert.deepEqual(
    known.map((s) => s.unit),
    ["bank-a"],
  );
});

test("updates: newest first from the index, then older history from the node", async () => {
  const { module, ctx, a } = network();
  await collect(module, ctx, "bank-a");
  // The cap is six headers, so the index covers offsets 5 to 10.

  const newest = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 4 });
  assert.equal(newest.source, "index");
  assert.deepEqual(
    newest.headers.map((h) => h.offset),
    [10, 9, 8, 7],
  );
  assert.equal(newest.nextBefore, 7);
  assert.equal(newest.collector.state, "live");
  assert.equal(newest.collector.coverageStartOffset, 5);
  assert.equal(newest.headers[0]?.unit, "bank-a");
  // What started each update: the root exercise and its acting party, kept in the index.
  assert.deepEqual(newest.headers[0]?.roots, [{ choice: "Transfer", templateId: "pkg1:Main:Iou", interfaceId: null, parties: [ALICE] }]);

  const second = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 4, before: newest.nextBefore });
  assert.equal(second.source, "index");
  assert.deepEqual(
    second.headers.map((h) => h.offset),
    [6, 5],
  );
  assert.equal(second.nextBefore, 5, "older history is on the node");

  const calls = a.calls.length;
  const third = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 3, before: second.nextBefore });
  assert.equal(third.source, "node");
  assert.deepEqual(
    third.headers.map((h) => h.offset),
    [4, 3, 2],
  );
  assert.equal(third.nextBefore, 2);
  assert.equal(third.headers[0]?.roots?.[0]?.choice, "Transfer", "read from the node, the same");
  assert.deepEqual(a.calls.slice(calls), [
    { method: "latestPrunedOffset", input: null },
    { method: "updatesPage", input: { afterOffset: 1, maxPageSize: 3, filter: { kind: "any-party" } } },
  ]);
  assert.equal(third.prunedUpTo, null);

  const last = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 3, before: 2 });
  assert.deepEqual(
    last.headers.map((h) => h.offset),
    [1],
  );
  assert.equal(last.nextBefore, null);
});

test("updates: nothing older is offered below what the node pruned", async () => {
  const { module, ctx, a } = network();
  a.prune(4);
  await collect(module, ctx, "bank-a");
  // The index starts right after the pruned offsets, so there is nothing older to read.
  const all = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 10 });
  assert.deepEqual(
    all.headers.map((h) => h.offset),
    [10, 9, 8, 7, 6, 5],
  );
  assert.equal(all.nextBefore, null);
  assert.equal(all.prunedUpTo, 4);
  assert.deepEqual(all.collector.prunedGap, { fromOffset: 1, toOffset: 4 });

  // Read from the node, the window stops at the pruning offset instead of failing below it.
  const page = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, { limit: 50 });
  assert.equal(page.source, "node");
  ctx.nodes.ledgers.get("bank-b")?.prune(3);
  const pruned = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, { limit: 50 });
  assert.deepEqual(
    pruned.headers.map((h) => h.offset),
    [4],
  );
  assert.equal(pruned.nextBefore, null);
  assert.equal(pruned.prunedUpTo, 3);
  const below = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, { before: 3 });
  assert.deepEqual(below.headers, []);
  assert.equal(below.nextBefore, null);
});

test("updates for one party: witnessed updates from the index, and the party's filter on the node", async () => {
  const { module, ctx, a } = network();
  await collect(module, ctx, "bank-a");
  const bob = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: BOB });
  assert.equal(bob.party, BOB);
  assert.deepEqual(
    bob.headers.map((h) => h.offset),
    [8, 5],
  );
  assert.equal(bob.nextBefore, 5);
  const older = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: BOB, before: 5 });
  assert.equal(older.source, "node");
  assert.deepEqual(
    older.headers.map((h) => h.offset),
    [2],
  );
  const input = a.callsOf("updatesPage").pop() as { filter: unknown };
  assert.deepEqual(input.filter, { kind: "parties", parties: [BOB] });
});

test("updates for a unit not collected yet are read from the node, from its ledger end", async () => {
  const { module, ctx } = network();
  const page = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, {});
  assert.equal(page.source, "node");
  assert.deepEqual(
    page.headers.map((h) => h.offset),
    [4, 3],
  );
  assert.equal(page.nextBefore, null);
  assert.equal(page.collector.state, "idle");
});

test("updates of a stopped unit: the index answers as of the last read, the node is not asked", async () => {
  const { module, ctx } = network();
  await collect(module, ctx, "bank-a");
  module.index.find("bank-a")!.state = "paused";
  ctx.setUnits([unitSnapshot("bank-a", { status: "stopped", intent: "stopped" })]);
  const page = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 2 });
  assert.deepEqual(
    page.headers.map((h) => h.offset),
    [10, 9],
  );
  assert.equal(page.collector.state, "paused");
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { before: 5 }), "node-unreachable", /parked/);
});

test("updates of a removed unit come from its departed index", async () => {
  const { module, ctx } = network();
  await collect(module, ctx, "bank-a");
  module.index.depart("bank-a", at(T0));
  ctx.setUnits([unitSnapshot("bank-b")]);
  const page = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { limit: 10 });
  assert.equal(page.departed, true);
  assert.equal(page.headers.length, 6);
  assert.equal(page.nextBefore, null);
});

test("updates: unknown units, units without a ledger, and failing nodes are errors with codes", async () => {
  const { module, ctx, b } = network();
  const missing = await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "nobody" }, {}), "not-found");
  assert.equal(API_ERROR_STATUS[missing.code], 404);
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "private-1" }, {}), "invalid-request", /no participant/);
  b.failNext("ledgerEnd", new NodeError("unreachable", "connection refused"));
  const down = await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, {}), "node-unreachable", /connection refused/);
  assert.deepEqual(down.details, { unit: "bank-b", reason: "unreachable", code: null });
  b.failNext("ledgerEnd", new NodeError("unauthorized", "no right"));
  // Not "unauthorized": that code means the session token, and would sign the web app out.
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, {}), "node-unreachable", /reader user/);
  ctx.snapshotError = new Error("Docker is not running");
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, {}), "internal", /network status/);
});

test("lookup: every participant is asked, and each answer is found, not found, or unknown with a reason", async () => {
  const { module, ctx } = network();
  const lookup = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, {});
  assert.equal(lookup.updateId, "tx-2");
  assert.deepEqual(
    lookup.results.map((r) => [r.unit, r.outcome]),
    [
      ["global", "not-found"],
      ["bank-a", "found"],
      ["bank-b", "found"],
      ["bank-c", "unknown"],
    ],
  );
  const onA = lookup.results.find((r) => r.unit === "bank-a");
  const onB = lookup.results.find((r) => r.unit === "bank-b");
  assert.ok(onA?.outcome === "found" && onB?.outcome === "found");
  // The same update id on two participants, at different offsets.
  assert.equal(onA.update.header.offset, 2);
  assert.equal(onB.update.header.offset, 3);
  assert.equal(onB.update.header.unit, "bank-b");
  assert.equal(onA.update.events.length, 2);
  const parked = lookup.results.find((r) => r.unit === "bank-c");
  assert.ok(parked?.outcome === "unknown");
  assert.equal(parked.reason, "The validator is parked.");
});

test("lookup for one party on one unit uses the party's filter on the node", async () => {
  const { module, ctx, a } = network();
  const asDso = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "bank-a", party: DSO });
  assert.deepEqual(asDso.results, [{ unit: "bank-a", outcome: "not-found" }]);
  assert.deepEqual(a.callsOf("updateById").pop(), { updateId: "tx-2", filter: { kind: "parties", parties: [DSO] } });

  const asBob = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "bank-a", party: BOB });
  assert.equal(asBob.party, BOB);
  const result = asBob.results[0];
  assert.ok(result?.outcome === "found");
  assert.ok(result.update.events.every((e) => e.witnesses.includes(BOB)));
});

test("lookup: node failures are unknown with the reason, never not found", async () => {
  const { module, ctx, a, b } = network();
  a.failNext("updateById", new NodeError("unreachable", "connection refused"));
  b.failNext("updateById", new NodeError("unauthorized", "token expired"));
  const lookup = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, {});
  const reasons = Object.fromEntries(lookup.results.map((r) => [r.unit, r.outcome === "unknown" ? r.reason : r.outcome]));
  assert.equal(reasons["bank-a"], "connection refused");
  assert.match(reasons["bank-b"] ?? "", /refused Sandtable's reader user/);

  a.failNext("updateById", new NodeError("not-found", "Update not found", "UPDATE_NOT_FOUND"));
  const one = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "bank-a" });
  assert.deepEqual(one.results, [{ unit: "bank-a", outcome: "not-found" }]);

  await rejects(call(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "nobody" }), "not-found");
  ctx.snapshotError = new Error("Docker is not running");
  await rejects(call(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, {}), "internal", /Name a unit/);
  const named = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "bank-a" });
  assert.equal(named.results[0]?.outcome, "found", "with a unit named, the node is asked anyway");
});

test("active contracts: at a stated offset, paged, optionally for one party", async () => {
  const { module, ctx, a } = network();
  const contract = (n: number, signatory: string, created: number, archived?: number) => ({
    contractId: `c${n}`,
    templateId: "pkg1:Main:Iou",
    synchronizerId: SYNC,
    signatories: [signatory],
    observers: [],
    payload: { n },
    createdAtOffset: created,
    ...(archived === undefined ? {} : { archivedAtOffset: archived }),
  });
  a.contracts = [contract(1, ALICE, 1), contract(2, BOB, 2), contract(3, ALICE, 3, 9), contract(4, ALICE, 8)];

  const first = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { pageSize: 2 });
  assert.equal(first.atOffset, 10, "the ledger end, stated");
  assert.deepEqual(
    first.contracts.map((c) => c.contractId),
    ["c1", "c2"],
  );
  assert.equal(first.nextPageToken, "2");
  const second = await call<ActiveContractsPage>(
    module,
    ctx,
    ledgerRoutes.activeContracts,
    { unit: "bank-a" },
    { pageSize: 2, offset: first.atOffset, pageToken: first.nextPageToken },
  );
  assert.deepEqual(
    second.contracts.map((c) => c.contractId),
    ["c4"],
  );
  assert.equal(second.nextPageToken, null);

  const past = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { offset: 5, party: ALICE });
  assert.deepEqual(
    past.contracts.map((c) => c.contractId),
    ["c1", "c3"],
  );
  assert.equal(past.party, ALICE);

  await rejects(call(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { pageToken: "2" }), "invalid-request", /offset/);
  await rejects(call(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-c" }, {}), "node-unreachable", /parked/);
  a.prunedUpTo = 4;
  await rejects(call(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { offset: 2 }), "invalid-request", /pruned/);
});

test("parties: the node's list, with aliases from the environment, local parties first", async () => {
  const { module, ctx, a } = network();
  a.knownParties = [
    { party: DSO, local: false },
    { party: BOB, local: false },
    { party: "op::1220", local: true },
    { party: ALICE, local: true },
  ];
  ctx.envValue = {
    version: 1,
    network: "demo",
    audience: "aud",
    units: [
      { id: "bank-a", kind: "validator", endpoints: [], parties: { alice: ALICE }, users: [], adminToken: "t" },
      { id: "bank-b", kind: "validator", endpoints: [], parties: { bob: BOB }, users: [], adminToken: "t" },
    ],
    apps: [],
  };
  const parties = await call<{ id: string; unit: string | null; alias: string | null; local: boolean; inSpec: boolean }[]>(module, ctx, ledgerRoutes.parties, {
    unit: "bank-a",
  });
  assert.deepEqual(parties, [
    { id: ALICE, unit: "bank-a", alias: "alice", local: true, inSpec: true },
    { id: "op::1220", unit: "bank-a", alias: null, local: true, inSpec: false },
    { id: BOB, unit: "bank-b", alias: "bob", local: false, inSpec: true },
    { id: DSO, unit: null, alias: null, local: false, inSpec: false },
  ]);

  ctx.envError = new Error("state unreadable");
  const plain = await call<{ alias: string | null }[]>(module, ctx, ledgerRoutes.parties, { unit: "bank-a" });
  assert.equal(plain.length, 4);
  assert.ok(plain.every((p) => p.alias === null));
});

test("bodies: absent means no filters, numbers may be text, and unknown fields are refused", () => {
  const updates = find(ledger, ledgerRoutes.updates).body;
  assert.ok(updates);
  assert.deepEqual(updates.parse(undefined), {});
  assert.deepEqual(updates.parse({ before: "120", limit: "5", party: ALICE }), { before: 120, limit: 5, party: ALICE });
  assert.throws(() => updates.parse({ befor: 3 }));
  assert.throws(() => updates.parse({ limit: 0 }));
  assert.throws(() => updates.parse({ limit: 501 }));
  assert.throws(() => updates.parse({ before: "soon" }));
  const contracts = find(ledger, ledgerRoutes.activeContracts).body;
  assert.deepEqual(contracts?.parse({ offset: "0", pageSize: "10" }), { offset: 0, pageSize: 10 });
  assert.equal(find(ledger, ledgerRoutes.collectors).body, undefined);
});

test("parties are listed as the participant admin user: the reader user may not list parties", async () => {
  const { module, ctx, a } = network();
  a.knownParties = [{ party: ALICE, local: true }];
  ctx.envValue = { version: 1, network: "demo", audience: "aud", units: [], apps: [] };
  ctx.nodes.actors.length = 0;
  await call(module, ctx, ledgerRoutes.parties, { unit: "bank-a" });
  assert.deepEqual(
    ctx.nodes.actors.filter((actor) => actor.unit === "bank-a").map((actor) => actor.userId),
    ["ledger-api-user"],
  );
});

// ---------------------------------------------------------------------------------------------
// Phase A3: aliases, `after`, contracts by template, and the live view.

function withAliases(ctx: FakeContext): void {
  ctx.envValue = {
    version: 1,
    network: "demo",
    audience: "aud",
    units: [
      { id: "bank-a", kind: "validator", endpoints: [], parties: { alice: ALICE }, users: [], adminToken: "t" },
      { id: "bank-b", kind: "validator", endpoints: [], parties: { bob: BOB }, users: [], adminToken: "t" },
    ],
    apps: [],
  };
}

test("a party may be named by alias: it resolves on the unit, then on any unit", async () => {
  const { module, ctx, a } = network();
  withAliases(ctx);
  await collect(module, ctx, "bank-a");
  const bob = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: "bob" });
  assert.equal(bob.party, BOB);
  assert.deepEqual(
    bob.headers.map((h) => h.offset),
    [8, 5],
  );
  const asAlice = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-2" }, { unit: "bank-a", party: "alice" });
  assert.equal(asAlice.party, ALICE);
  assert.deepEqual(a.callsOf("updateById").pop(), { updateId: "tx-2", filter: { kind: "parties", parties: [ALICE] } });
  a.contracts = [{ contractId: "c1", templateId: "pkg1:Main:Iou", synchronizerId: SYNC, signatories: [ALICE], observers: [], payload: {}, createdAtOffset: 1 }];
  const acs = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { party: "alice" });
  assert.equal(acs.party, ALICE);
  // An id is used as it is, without reading the env.
  ctx.envError = new Error("state unreadable");
  const byId = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: BOB });
  assert.equal(byId.party, BOB);
  // An alias that cannot be resolved is an error with the reason, never every party's view.
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: "bob" }), "internal", /aliases could not be read/);
  ctx.envError = null;
  await rejects(call(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: "mallory" }), "not-found", /No party has the alias "mallory".*alice, bob/);
});

test("after: only updates above an offset, from the index and from the node", async () => {
  const { module, ctx } = network();
  await collect(module, ctx, "bank-a");
  // The index covers offsets 5 to 10.
  const since = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 7 });
  assert.equal(since.after, 7);
  assert.deepEqual(
    since.headers.map((h) => h.offset),
    [10, 9, 8],
  );
  assert.equal(since.nextBefore, null, "nothing older above the offset");
  // The newest one after an offset: what updates/latest shows.
  const latest = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 7, limit: 1 });
  assert.deepEqual(
    latest.headers.map((h) => h.offset),
    [10],
  );
  const none = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 10 });
  assert.deepEqual(none.headers, []);
  assert.equal(none.collector.state, "live");
  // Paging back within the range, then into the node's history, stops at the offset.
  const paged = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 2, limit: 3 });
  assert.deepEqual(
    paged.headers.map((h) => h.offset),
    [10, 9, 8],
  );
  const older = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 2, before: 6, limit: 3 });
  assert.deepEqual(
    older.headers.map((h) => h.offset),
    [5],
  );
  assert.equal(older.nextBefore, 5);
  const node = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 2, before: 5, limit: 10 });
  assert.equal(node.source, "node");
  assert.deepEqual(
    node.headers.map((h) => h.offset),
    [4, 3],
  );
  assert.equal(node.nextBefore, null);
  const empty = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { after: 6, before: 7 });
  assert.deepEqual(empty.headers, []);
  // A unit not collected yet: from the node, above the offset.
  const fromNode = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-b" }, { after: 3 });
  assert.deepEqual(
    fromNode.headers.map((h) => h.offset),
    [4],
  );
});

test("active contracts by template: the node's pages are filtered until the page is full", async () => {
  const { module, ctx, a } = network();
  const contract = (n: number, template: string) => ({
    contractId: `c${n}`,
    templateId: template,
    synchronizerId: SYNC,
    signatories: [ALICE],
    observers: [],
    payload: { n },
    createdAtOffset: 1,
  });
  a.contracts = [
    contract(1, "hello1:Hello:Token"),
    contract(2, "hello1:Hello:TransferOffer"),
    contract(3, "other:Hello:Token"),
    contract(4, "hello2:Hello:Token"),
    contract(5, "hello1:Hello:TransferOffer"),
  ];
  a.packageList = [
    { packageId: "hello1", name: "sandtable-hello", version: "0.1.0" },
    { packageId: "hello2", name: "sandtable-hello", version: "0.2.0" },
    { packageId: "other", name: "other", version: "1.0.0" },
  ];
  const any = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { template: "Hello:Token", pageSize: 2 });
  assert.equal(any.template, "Hello:Token");
  // Every match of the node's pages that were read, so none is skipped by the next page.
  assert.deepEqual(
    any.contracts.map((c) => c.contractId),
    ["c1", "c3", "c4"],
  );
  assert.equal(any.read, 4);
  assert.equal(any.nextPageToken, "4");
  const rest = await call<ActiveContractsPage>(
    module,
    ctx,
    ledgerRoutes.activeContracts,
    { unit: "bank-a" },
    { template: "Hello:Token", pageSize: 2, offset: any.atOffset, pageToken: any.nextPageToken },
  );
  assert.deepEqual(rest.contracts, []);
  assert.equal(rest.read, 1);
  assert.equal(rest.nextPageToken, null);

  const byName = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { template: "#sandtable-hello:Hello:Token" });
  assert.deepEqual(
    byName.contracts.map((c) => c.contractId),
    ["c1", "c4"],
  );
  const byId = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { template: "hello1:Hello:TransferOffer" });
  assert.deepEqual(
    byId.contracts.map((c) => c.contractId),
    ["c2", "c5"],
  );
  // Without a filter: one page of the node's, as before.
  const all = await call<ActiveContractsPage>(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { pageSize: 2 });
  assert.equal(all.template, null);
  assert.equal(all.read, 2);
  await rejects(call(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { template: "Token" }), "invalid-request", /not a template/);
  // The package list cannot be read: a filter by package name fails, rather than match nothing.
  a.failNext("packages", new NodeError("unreachable", "connection refused"));
  await rejects(call(module, ctx, ledgerRoutes.activeContracts, { unit: "bank-a" }, { template: "#sandtable-hello:Hello:Token" }), "node-unreachable");
});

test("live: the newest updates across units, filtered, with the filter resolved for what arrives later", async () => {
  const { module, ctx } = network();
  withAliases(ctx);
  await collect(module, ctx, "bank-a");
  await collect(module, ctx, "bank-b");
  const all = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { limit: 4 });
  assert.equal(all.headers.length, 4);
  for (let i = 1; i < all.headers.length; i += 1) assert.ok(all.headers[i - 1]!.recordTime >= all.headers[i]!.recordTime);
  assert.deepEqual(
    all.collectors.map((s) => s.unit),
    ["global", "bank-a", "bank-b", "bank-c"],
  );
  const bob = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { party: "bob" });
  assert.equal(bob.filter.party, BOB);
  assert.ok(bob.headers.every((h) => h.witnesses.includes(BOB)));
  assert.deepEqual([...new Set(bob.headers.map((h) => h.unit))].sort(), ["bank-a", "bank-b"]);
  const onB = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { unit: "bank-b", template: "Main:Iou" });
  assert.deepEqual(
    onB.headers.map((h) => h.offset),
    [4, 3],
  );
  assert.equal(onB.filter.template?.module, "Main");
  const none = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { template: "Main:Other" });
  assert.deepEqual(none.headers, []);
  await rejects(call(module, ctx, ledgerRoutes.live, {}, { unit: "nobody" }), "not-found");
});

test("live and collectors take app: an app's updates, held by its validators or witnessed by its parties, and each update's apps", async () => {
  const { module, ctx } = network();
  withAliases(ctx);
  // A lending app on bank-b, whose party is bob.
  ctx.snapshot = {
    ...ctx.snapshot,
    apps: [{ id: "lender", title: "Lender", source: { kind: "path", path: "l.json" }, validators: ["bank-b"], parties: ["bob"], users: [], dars: [] }],
  };
  ctx.envValue = { ...ctx.envValue, apps: [{ id: "lender", title: "Lender", validators: ["bank-b"], parties: { bob: BOB }, users: [] }] };
  await collect(module, ctx, "bank-a");
  await collect(module, ctx, "bank-b");
  const all = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, {});
  const lender = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { app: "lender" });
  assert.ok(lender.headers.length > 0);
  assert.ok(lender.headers.every((h) => lender.apps[h.updateId]?.includes("lender")));
  assert.ok(
    all.headers.filter((h) => all.apps[h.updateId] === undefined).every((h) => h.unit === "bank-a" && !h.witnesses.includes(BOB)),
    "an update of no app is held by bank-a alone, and bob is not in it",
  );
  await rejects(call(module, ctx, ledgerRoutes.live, {}, { app: "nope" }), "invalid-request", /no app nope: its apps are lender/);
  const collectors = await call<{ unit: string }[]>(module, ctx, ledgerRoutes.collectors, {}, undefined, { app: "lender" });
  assert.deepEqual(
    collectors.map((s) => s.unit),
    ["bank-b"],
  );
});

test("template types: from the spec's DARs, unknown when the spec cannot be read", async () => {
  const { module, ctx } = network();
  const types = await call<{ status: string; reason?: string }>(module, ctx, ledgerRoutes.templateTypes, { templateId: "pkg1:Main:Iou" });
  // The fake context's spec cannot be read.
  assert.equal(types.status, "unknown");
});

// Network automation (shared/automation.ts): Splice's own transactions that only network parties
// witnessed. On bank-a: alice's Ious at 1 and 6, the validator's rewards at 2 and 5 and an amulet
// merge at 3, and alice's amulet transfer at 4. The SV holds the transfer and the rewards at 5, and
// lists only the DSO as their witness, since it hosts neither alice nor bank-a's operator.
function automationNetwork(): { module: LedgerServerModule; ctx: FakeContext } {
  const operatorA = "st-banka-1::1220aa";
  const dso = "DSO::1220dd";
  const amulet = "a6c49435:Splice.Amulet:Amulet";
  const module = createLedgerModule();
  const ctx = new FakeContext([unitSnapshot("global", { operatorParty: "sv1::1220cc" }), unitSnapshot("bank-a", { operatorParty: operatorA })]);
  const a = ctx.nodes.add("bank-a");
  const sv = ctx.nodes.add("global");
  const time = (second: number) => at(T0 + second * 1000);
  a.add(
    makeUpdate(1, { parties: [ALICE], updateId: "iou-1" }),
    makeUpdate(2, { parties: [operatorA, dso], template: amulet, updateId: "rewards-2" }),
    makeUpdate(3, { parties: [operatorA], template: amulet, updateId: "merge-3" }),
    makeUpdate(4, { parties: [ALICE, dso], template: amulet, updateId: "transfer-4", recordTime: time(4) }),
    makeUpdate(5, { parties: [operatorA, dso], template: amulet, updateId: "rewards-5", recordTime: time(5) }),
    makeUpdate(6, { parties: [ALICE], updateId: "iou-6" }),
  );
  sv.add(
    makeUpdate(10, { parties: [dso], template: amulet, updateId: "transfer-4", recordTime: time(4) }),
    makeUpdate(11, { parties: [dso], template: amulet, updateId: "rewards-5", recordTime: time(5) }),
  );
  return { module, ctx };
}

test("updates with hideAutomation: network automation is skipped, the page still fills, and what was skipped is counted", async () => {
  const { module, ctx } = automationNetwork();
  await collect(module, ctx, "bank-a");
  const everything = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, {});
  assert.equal(everything.headers.length, 6);
  assert.equal(everything.hiddenAutomation, null);
  const newest = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { hideAutomation: "true", limit: 2 });
  assert.deepEqual(
    newest.headers.map((h) => h.updateId),
    ["iou-6", "transfer-4"],
  );
  assert.equal(newest.hiddenAutomation, 1);
  assert.equal(newest.nextBefore, 4);
  const older = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { hideAutomation: true, limit: 2, before: 4 });
  assert.deepEqual(
    older.headers.map((h) => h.updateId),
    ["iou-1"],
  );
  assert.equal(older.hiddenAutomation, 2);
  assert.equal(older.nextBefore, null);
  // A party's list hides nothing it witnessed: alice's transfer is not automation.
  const alice = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { party: ALICE, hideAutomation: true });
  assert.deepEqual(
    alice.headers.map((h) => h.updateId),
    ["iou-6", "transfer-4", "iou-1"],
  );
  assert.equal(alice.hiddenAutomation, 0);
});

test("updates with hideAutomation from the node, and with no operator party known", async () => {
  const { module, ctx } = automationNetwork();
  // bank-a is not collected, so the page is read from the node.
  const fromNode = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { hideAutomation: true });
  assert.equal(fromNode.source, "node");
  assert.deepEqual(
    fromNode.headers.map((h) => h.updateId),
    ["iou-6", "transfer-4", "iou-1"],
  );
  assert.equal(fromNode.hiddenAutomation, 3);
  // No unit reports its operator party: only the DSO is known as a network party, so the updates
  // bank-a's operator witnessed are kept.
  ctx.snapshot = { ...ctx.snapshot, units: ctx.snapshot.units.map((unit) => ({ ...unit, operatorParty: null })) };
  const unknown = await call<UpdatePage>(module, ctx, ledgerRoutes.updates, { unit: "bank-a" }, { hideAutomation: true });
  assert.equal(unknown.headers.length, 6);
  assert.equal(unknown.hiddenAutomation, 0);
});

test("live with hideAutomation: an update is left out only when it is automation on every unit that holds it", async () => {
  const { module, ctx } = automationNetwork();
  await collect(module, ctx, "bank-a");
  await collect(module, ctx, "global");
  const live = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { hideAutomation: true });
  // The transfer is automation on the SV, not on bank-a, so it is listed with both units.
  assert.deepEqual(
    live.headers.map((h) => `${h.unit} ${h.updateId}`),
    ["bank-a iou-6", "bank-a transfer-4", "global transfer-4", "bank-a iou-1"],
  );
  assert.deepEqual(live.automation, { networkParties: ["sv1::1220cc", "st-banka-1::1220aa"], hidden: 3 });
  // Only those newer than the oldest one listed are counted when the list is full.
  const two = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { hideAutomation: true, limit: 2 });
  assert.deepEqual(
    two.headers.map((h) => `${h.unit} ${h.updateId}`),
    ["bank-a iou-6", "bank-a transfer-4"],
  );
  assert.equal(two.automation?.hidden, 1);
  const shown = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, {});
  assert.equal(shown.automation, null);
  assert.equal(new Set(shown.headers.map((h) => h.updateId)).size, 6);
});

// A lender's loan workflow, matched on bank-a through offset 10 and on bank-b through offset 3, where a
// read failed at offset 4. tx-2 is an offer on both units; tx-5 an accept on bank-a; tx-8 fits both
// steps on bank-a.
function loanMatching(): WorkflowMatching {
  const label = (step: string, unplaced = false): WorkflowLabel => ({
    app: "lender",
    workflow: "loan",
    title: "Loan",
    step,
    stepTitle: step === "offer" ? "Lender offers" : "Borrower accepts",
    leg: null,
    legTitle: null,
    how: unplaced ? "action" : "lineage",
    unplaced,
  });
  const steps: Record<string, WorkflowLabel[]> = { "tx-2": [label("offer")], "tx-5": [label("accept")], "tx-8": [label("offer", true), label("accept", true)] };
  const coverage = [
    { unit: "bank-a", through: 10, stopped: null },
    { unit: "bank-b", through: 3, stopped: { offset: 4, reason: "connection refused" } },
  ];
  const matches: WorkflowMatches = {
    workflows: [],
    options: [
      {
        app: "lender",
        workflow: "loan",
        title: "Loan",
        steps: [
          { id: "offer", title: "Lender offers" },
          { id: "accept", title: "Borrower accepts" },
        ],
      },
    ],
    problems: 1,
    coverage,
    labelsOf: (unit, updateId, offset) => {
      const through = coverage.find((item) => item.unit === unit)?.through ?? null;
      if (through === null || through < offset) return null;
      return steps[updateId] ?? [];
    },
  };
  return { advance: async () => matches };
}

test("live with a workflow: the updates matched to it or to one step of it, unplaced ones under each step, and each update's steps", async () => {
  const { module, ctx } = network(loanMatching());
  await collect(module, ctx, "bank-a");
  await collect(module, ctx, "bank-b");
  const all = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, {});
  assert.deepEqual(Object.keys(all.workflows?.labels ?? {}).sort(), ["tx-2", "tx-5", "tx-8"]);
  assert.equal(all.workflows?.problems, 1);
  assert.equal(all.filter.workflow, null);

  const loan = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { workflow: "lender/loan" });
  assert.deepEqual(loan.filter.workflow, { app: "lender", workflow: "loan", step: null });
  // An update's steps are those of every unit that holds it: tx-5 is past where bank-b's matching
  // stopped, but bank-a placed it, so it is listed with both units. bank-a's index keeps its six
  // newest updates, so tx-2 is listed from bank-b.
  assert.deepEqual(loan.headers.map((h) => `${h.updateId}@${h.unit}`).sort(), ["tx-2@bank-b", "tx-5@bank-a", "tx-5@bank-b", "tx-8@bank-a"]);
  const accept = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, { workflow: "lender/loan", step: "accept" });
  assert.deepEqual([...new Set(accept.headers.map((h) => h.updateId))].sort(), ["tx-5", "tx-8"]);
  assert.deepEqual(
    accept.workflows?.labels["tx-8"]?.map((l) => [l.step, l.unplaced]),
    [
      ["offer", true],
      ["accept", true],
    ],
  );

  await rejects(call(module, ctx, ledgerRoutes.live, {}, { workflow: "lender/nope" }), "not-found", /The workflows are lender\/loan/);
  await rejects(call(module, ctx, ledgerRoutes.live, {}, { workflow: "lender/loan", step: "repay" }), "not-found", /Those it has are offer, accept/);
  assert.throws(() => find(module, ledgerRoutes.live).body?.parse({ workflow: "loan" }));
});

test("live without workflow specs: no workflows, and a workflow filter names what is missing", async () => {
  const { module, ctx } = network({ advance: async () => null });
  await collect(module, ctx, "bank-a");
  const all = await call<LiveSnapshot>(module, ctx, ledgerRoutes.live, {}, {});
  assert.equal(all.workflows, null);
  await rejects(call(module, ctx, ledgerRoutes.live, {}, { workflow: "lender/loan" }), "not-found", /No app lists a sound workflow spec lender\/loan\.$/);
});

test("lookup with workflow specs: each unit's steps, or why they are unknown there", async () => {
  const { module, ctx } = network(loanMatching());
  await collect(module, ctx, "bank-a");
  await collect(module, ctx, "bank-b");
  const lookup = await call<UpdateLookup>(module, ctx, ledgerRoutes.lookup, { updateId: "tx-5" }, {});
  assert.deepEqual(
    lookup.workflows?.labels["bank-a"]?.map((l) => l.step),
    ["accept"],
  );
  assert.deepEqual(lookup.workflows?.unknown, { "bank-b": "Matching stopped at offset 4 on bank-b: connection refused" });
});

test("an update's steps: the submitting participant's when it has matched them, else the units that placed it", () => {
  const label = (workflow: string, step: string, unplaced = false): WorkflowLabel => ({
    app: "dex",
    workflow,
    title: workflow,
    step,
    stepTitle: step,
    leg: null,
    legTitle: null,
    how: "action",
    unplaced,
  });
  // The registry sees only a swap's allocation, which looks like a pool's seed; the trader's node submitted it.
  const trader = { labels: [label("swap", "request")], submitter: true };
  const registry = { labels: [label("pool-creation", "seed")], submitter: false };
  assert.deepEqual(
    mergeLabels([registry, trader]).map((l) => `${l.workflow}/${l.step}`),
    ["swap/request"],
  );
  // The submitter matched nothing: the transaction is no step, whatever a part of it looks like.
  assert.deepEqual(mergeLabels([registry, { labels: [], submitter: true }]), []);
  // The submitter's matching has not reached it: the others decide, placed over unplaced.
  const unplaced = { labels: [label("swap", "cancelled", true), label("provide-liquidity", "cancelled", true)], submitter: false };
  assert.deepEqual(
    mergeLabels([{ labels: null, submitter: true }, unplaced, registry]).map((l) => `${l.workflow}/${l.step}`),
    ["pool-creation/seed"],
  );
  assert.equal(mergeLabels([unplaced]).length, 2);
});
