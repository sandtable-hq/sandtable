import assert from "node:assert/strict";
import { test } from "node:test";
import { COLLECTOR_STATES, type ActiveContract, type LedgerEvent } from "@sandtable/model";
import { cliCommands } from "./cli.ts";
import { ledgerRoutes, type LedgerCollectorStatus } from "./routes.ts";
import {
  beforeSearch,
  buildEventTree,
  collectorFor,
  countEvents,
  defaultUnit,
  describeCoverage,
  eventTitle,
  filterContracts,
  formatJson,
  ledgerKeys,
  locationPath,
  OVERVIEW,
  parseBefore,
  parseLocation,
  partyIdHead,
  partyList,
  presentCollector,
  presentEventKind,
  presentResult,
  shortParty,
  templateName,
  unitsWithNewUpdates,
  viewOf,
  type LedgerLocation,
} from "./view.ts";

const ALICE = "alice::1220a11ce5eed";
const BOB = "bob::1220b0b";

function status(overrides: Partial<LedgerCollectorStatus> = {}): LedgerCollectorStatus {
  return {
    unit: "bank-a",
    source: "updates",
    state: "live",
    lastOffset: 40,
    coverageStartOffset: 3,
    recordTimes: {},
    error: null,
    instanceId: "a1",
    departed: false,
    headerCount: 12,
    ledgerEndOffset: 40,
    prunedGap: null,
    detail: null,
    updatedAt: null,
    ...overrides,
  };
}

test("every collector state has a presentation, and only live data is current", () => {
  for (const state of COLLECTOR_STATES) {
    const p = presentCollector(state);
    assert.ok(p.label.length > 0 && p.meaning.endsWith("."), state);
  }
  assert.deepEqual(
    COLLECTOR_STATES.filter((s) => presentCollector(s).data === "current"),
    ["live"],
  );
  // A failed read never looks like an empty, healthy list.
  for (const state of ["offline", "unauthorized", "error"] as const) {
    assert.equal(presentCollector(state).data, "stale");
    assert.notEqual(presentCollector(state).tone, "ok");
  }
  assert.equal(presentCollector("offline").tone, "unknown");
});

test("the current collector of a unit, or its newest departed one", () => {
  const departed = status({ instanceId: "a0", departed: true });
  const current = status({ instanceId: "a1" });
  assert.equal(collectorFor([departed, current], "bank-a"), current);
  assert.equal(collectorFor([departed], "bank-a"), departed);
  assert.equal(collectorFor([current], "bank-b"), null);
  assert.equal(collectorFor(undefined, "bank-a"), null);
});

test("coverage sentences say what the index holds, what the node holds, and any gap", () => {
  assert.deepEqual(describeCoverage(status()), ["The index holds 12 updates from offset 3 to 40. Older updates are read from the node."]);
  assert.deepEqual(describeCoverage(status({ lastOffset: null, headerCount: 0 })), ["Sandtable has not read this unit's updates yet."]);
  const behind = describeCoverage(status({ state: "offline", ledgerEndOffset: 55, prunedGap: { fromOffset: 4, toOffset: 9 }, departed: true }));
  assert.equal(behind.length, 4);
  assert.match(behind[1] ?? "", /ledger end was 55/);
  assert.match(behind[0] ?? "", /down to offset 10, are read from the node/);
  assert.match(behind[2] ?? "", /pruned offsets 4 to 9/);
  assert.match(behind[3] ?? "", /removed/);
});

test("units with new updates are the ones whose collector stored or read more", () => {
  const before = [status(), status({ unit: "bank-b", lastOffset: 7 })];
  const after = [status(), status({ unit: "bank-b", lastOffset: 9 }), status({ unit: "bank-c" })];
  assert.deepEqual(unitsWithNewUpdates(before, after), ["bank-b", "bank-c"]);
  assert.deepEqual(unitsWithNewUpdates(after, after), []);
  assert.deepEqual(unitsWithNewUpdates(after, [status({ instanceId: "a2" })]), ["bank-a"]);
});

const created = (id: string, witnesses = [ALICE]): LedgerEvent => ({
  kind: "created",
  eventId: id,
  contractId: `c-${id}`,
  templateId: "1220pkg:Main.Sub:Iou",
  witnesses,
  signatories: witnesses,
  observers: [],
  payload: { id },
});
const exercised = (id: string, children: string[]): LedgerEvent => ({
  kind: "exercised",
  eventId: id,
  contractId: `c-${id}`,
  templateId: "1220pkg:Main:Offer",
  choice: "Accept",
  consuming: true,
  actingParties: [BOB],
  witnesses: [ALICE, BOB],
  argument: {},
  result: null,
  children,
});

test("the event tree nests children under the exercise that caused them", () => {
  const tree = buildEventTree([exercised("e0", ["e1", "e2"]), created("e1"), exercised("e2", ["e3"]), created("e3"), created("e4")]);
  assert.deepEqual(
    tree.roots.map((n) => n.event.eventId),
    ["e0", "e4"],
  );
  const root = tree.roots[0];
  assert.deepEqual(
    root?.children.map((n) => n.event.eventId),
    ["e1", "e2"],
  );
  assert.deepEqual(
    root?.children[1]?.children.map((n) => n.event.eventId),
    ["e3"],
  );
  assert.equal(tree.hidden, 0);
});

test("children outside a party's view are counted, and a cycle does not loop", () => {
  const view = buildEventTree([exercised("e0", ["e1", "missing"]), created("e1")]);
  assert.equal(view.hidden, 1);
  assert.equal(view.roots[0]?.hiddenChildren, 1);
  const cycle = buildEventTree([exercised("a", ["b"]), exercised("b", ["a"])]);
  assert.deepEqual(
    cycle.roots.map((n) => n.event.eventId),
    ["a"],
  );
  assert.deepEqual(
    cycle.roots[0]?.children.map((n) => n.event.eventId),
    ["b"],
  );
  assert.equal(buildEventTree([]).roots.length, 0);
});

test("events have titles and counts", () => {
  const events = [
    exercised("e0", ["e1"]),
    created("e1"),
    { kind: "archived", eventId: "e2", contractId: "c", templateId: "p:M:T", witnesses: [] } as LedgerEvent,
  ];
  assert.deepEqual(countEvents(events), { created: 1, exercised: 1, archived: 1 });
  assert.equal(eventTitle(events[0] as LedgerEvent), "Exercised Accept on Main:Offer");
  assert.equal(eventTitle(events[1] as LedgerEvent), "Created Main.Sub:Iou");
  assert.equal(eventTitle(events[2] as LedgerEvent), "Archived M:T");
  // In a tree, each kind has its own word and shape, never color alone.
  const kinds = (["created", "exercised", "archived"] as const).map(presentEventKind);
  assert.equal(new Set(kinds.map((kind) => kind.glyph)).size, 3);
  assert.deepEqual(
    kinds.map((kind) => kind.label),
    ["created", "exercised", "archived"],
  );
});

test("names are shortened for display", () => {
  assert.equal(templateName("#app:Main:Iou"), "Main:Iou");
  assert.equal(templateName("Iou"), "Iou");
  assert.equal(shortParty(ALICE), "alice::1220a11c…");
  assert.equal(shortParty(BOB), "bob::1220b0b");
  assert.equal(partyList([ALICE, BOB, ALICE, BOB], 2), "alice::1220a11c…, bob::1220b0b and 2 more");
  assert.equal(partyList([]), "none");
  assert.equal(partyIdHead(ALICE), "alice::".length + 8);
  assert.equal(partyIdHead("no-hint"), 10);
  assert.equal(formatJson({ a: 1 }), '{\n  "a": 1\n}');
  assert.equal(formatJson(undefined), "(none)");
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  assert.equal(formatJson(cyclic), "[object Object]");
});

test("contracts filter by template, contract id, or stakeholder", () => {
  const contract = (contractId: string, templateId: string, signatory: string): ActiveContract => ({
    contractId,
    templateId,
    synchronizerId: "s",
    signatories: [signatory],
    observers: [],
    payload: {},
    createdAtOffset: 1,
  });
  const all = [contract("c1", "p:Main:Iou", ALICE), contract("c2", "p:Main:Offer", BOB)];
  assert.deepEqual(
    filterContracts(all, "offer").map((c) => c.contractId),
    ["c2"],
  );
  assert.deepEqual(
    filterContracts(all, "alice").map((c) => c.contractId),
    ["c1"],
  );
  assert.equal(filterContracts(all, "  ").length, 2);
});

test("lookup results are presented without turning a failure into absence", () => {
  assert.equal(presentResult({ unit: "a", outcome: "unknown", reason: "connection refused" }, null).text, "connection refused");
  assert.equal(presentResult({ unit: "a", outcome: "unknown", reason: "x" }, null).tone, "unknown");
  assert.match(presentResult({ unit: "a", outcome: "not-found" }, BOB).text, /no events of this update for bob/);
});

test("screen locations parse and print back", () => {
  const cases: [string, LedgerLocation][] = [
    ["/", OVERVIEW],
    ["/units/bank-a", { unit: "bank-a", party: null, tab: "updates", updateId: null }],
    ["/units/bank-a/contracts", { unit: "bank-a", party: null, tab: "contracts", updateId: null }],
    ["/units/bank-a/updates/1220ab", { unit: "bank-a", party: null, tab: "updates", updateId: "1220ab" }],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}`, { unit: "bank-a", party: ALICE, tab: "updates", updateId: null }],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}/contracts`, { unit: "bank-a", party: ALICE, tab: "contracts", updateId: null }],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}/updates/u1`, { unit: "bank-a", party: ALICE, tab: "updates", updateId: "u1" }],
  ];
  for (const [path, location] of cases) {
    assert.deepEqual(parseLocation(path), location, path);
    assert.equal(locationPath(location), path === "/" ? "/" : path);
  }
  assert.equal(parseLocation(""), OVERVIEW);
  // One tab per view; updates and contracts belong to a unit.
  assert.equal(viewOf(OVERVIEW, false), "overview");
  assert.equal(viewOf(OVERVIEW, true), "privacy");
  assert.equal(viewOf({ unit: "bank-a", party: null, tab: "contracts", updateId: null }, false), "contracts");
  assert.equal(viewOf({ unit: "bank-a", party: null, tab: "updates", updateId: "u1" }, false), "updates");
  assert.equal(defaultUnit([status({ unit: "old", departed: true }), status({ unit: "bank-a" })]), "bank-a");
  assert.equal(defaultUnit([status({ unit: "old", departed: true })]), "old");
  assert.equal(defaultUnit(undefined), null);
  for (const bad of ["/units", "/elsewhere", "/units/a/parties", "/units/a/what", "/units/a/updates", "/units/%E0%A4%A"])
    assert.equal(parseLocation(bad), null, bad);
});

test("the page cursor lives in the search string", () => {
  assert.equal(parseBefore("?before=120"), 120);
  assert.equal(parseBefore(""), null);
  assert.equal(parseBefore("?before=0"), null);
  assert.equal(parseBefore("?before=-3"), null);
  assert.equal(parseBefore("?before=abc"), null);
  assert.equal(beforeSearch(120), "?before=120");
  assert.equal(beforeSearch(null), "");
});

test("cache keys: the newest page of a unit's lists shares a prefix that older pages do not", () => {
  const prefix = ledgerKeys.latestPrefix("bank-a");
  assert.ok(ledgerKeys.updates("bank-a", null, null).startsWith(prefix));
  assert.ok(ledgerKeys.updates("bank-a", ALICE, null).startsWith(prefix));
  assert.ok(!ledgerKeys.updates("bank-a", null, 40).startsWith(prefix));
  assert.ok(!ledgerKeys.updates("bank-ab", null, null).startsWith(prefix));
  assert.notEqual(ledgerKeys.contracts("bank-a", null, 4, null), ledgerKeys.contracts("bank-a", null, 4, "2"));
});

test("CLI commands name the feature's routes and declare every path parameter", () => {
  const routes = Object.values(ledgerRoutes);
  const names = new Set<string>();
  for (const command of cliCommands) {
    assert.ok(!names.has(command.name), `${command.name} is unique`);
    names.add(command.name);
    assert.ok(
      routes.some((r) => r.path === command.route.path && r.method === command.route.method),
      command.name,
    );
    const pathParams = [...command.route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
    const declared = command.arguments.filter((a) => a.in === "path").map((a) => a.name);
    assert.deepEqual(declared, pathParams, command.name);
    for (const argument of command.arguments) if (argument.in === "path") assert.ok(argument.required);
    // Routes without a body take no body arguments.
    if (command.route.method === "GET") assert.ok(command.arguments.every((a) => a.in === "path"));
  }
  for (const wanted of ["updates", "tx", "acs"]) assert.ok(names.has(wanted), wanted);
});
