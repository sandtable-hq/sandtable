import assert from "node:assert/strict";
import { test } from "node:test";
import { COLLECTOR_STATES, appFilterOf, type ActiveContract, type LedgerEvent } from "@sandtable/model";
import { cliCommands } from "./cli.ts";
import { ledgerRoutes, type LedgerCollectorStatus } from "./routes.ts";
import {
  appsOfUpdate,
  describeApps,
  partiesOfUpdate,
  beforeSearch,
  buildEventTree,
  collectorFor,
  countEvents,
  defaultUnit,
  describeCoverage,
  describeHidden,
  eventTitle,
  filterContracts,
  formatJson,
  hidesAutomation,
  isLivePath,
  LATEST,
  ledgerKeys,
  listSearch,
  liveSearch,
  locationPath,
  OVERVIEW,
  parseAfter,
  parseBefore,
  parseLiveFilter,
  parseLocation,
  parseShowAutomation,
  parseTemplateParam,
  partyIdHead,
  partyList,
  presentCollector,
  presentEventKind,
  presentResult,
  shortParty,
  templateName,
  templateSearch,
  unitLocation,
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
  interfaceId: null,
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
  const at = (rest: Partial<LedgerLocation>): LedgerLocation => ({ ...OVERVIEW, unit: "bank-a", ...rest });
  const cases: [string, LedgerLocation][] = [
    ["/", OVERVIEW],
    ["/units/bank-a", at({})],
    ["/units/bank-a/contracts", at({ tab: "contracts" })],
    ["/units/bank-a/updates/1220ab", at({ updateId: "1220ab" })],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}`, at({ party: ALICE })],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}/contracts`, at({ party: ALICE, tab: "contracts" })],
    [`/units/bank-a/parties/${encodeURIComponent(ALICE)}/updates/u1`, at({ party: ALICE, updateId: "u1" })],
    // Phase A3: aliases, latest, the lineage, and a contract's page.
    ["/units/bank-a/parties/alice", at({ party: "alice" })],
    ["/units/bank-a/parties/alice/contracts", at({ party: "alice", tab: "contracts" })],
    ["/units/bank-a/updates/latest", at({ updateId: LATEST })],
    ["/units/bank-a/parties/alice/updates/latest", at({ party: "alice", updateId: LATEST })],
    ["/units/bank-a/updates/u1/lineage", at({ updateId: "u1", lineage: true })],
    ["/units/bank-a/parties/bob/updates/u1/lineage", at({ party: "bob", updateId: "u1", lineage: true })],
    ["/units/bank-a/contracts/00abcdef", at({ tab: "contracts", contractId: "00abcdef" })],
    ["/units/bank-a/parties/alice/contracts/00abcdef", at({ party: "alice", tab: "contracts", contractId: "00abcdef" })],
  ];
  for (const [path, location] of cases) {
    assert.deepEqual(parseLocation(path), location, path);
    assert.equal(locationPath(location), path === "/" ? "/" : path);
  }
  assert.equal(parseLocation(""), OVERVIEW);
  assert.deepEqual(unitLocation("bank-b", { tab: "contracts" }), { ...OVERVIEW, unit: "bank-b", tab: "contracts" });
  // One tab per view; updates and contracts belong to a unit.
  assert.equal(viewOf(OVERVIEW, null), "overview");
  assert.equal(viewOf(OVERVIEW, "privacy"), "privacy");
  assert.equal(viewOf(OVERVIEW, "live"), "live");
  assert.equal(viewOf(at({ tab: "contracts" }), null), "contracts");
  assert.equal(viewOf(at({ tab: "contracts", contractId: "00ab" }), null), "contracts");
  assert.equal(viewOf(at({ updateId: "u1" }), null), "updates");
  assert.equal(viewOf(at({ updateId: "u1", lineage: true }), null), "updates");
  assert.equal(defaultUnit([status({ unit: "old", departed: true }), status({ unit: "bank-a" })]), "bank-a");
  assert.equal(defaultUnit([status({ unit: "old", departed: true })]), "old");
  assert.equal(defaultUnit(undefined), null);
  for (const bad of [
    "/units",
    "/elsewhere",
    "/units/a/parties",
    "/units/a/what",
    "/units/a/updates",
    "/units/%E0%A4%A",
    "/units/a/updates/latest/lineage",
    "/units/a/updates/u1/tree",
    "/units/a/contracts/c1/more",
  ])
    assert.equal(parseLocation(bad), null, bad);
  assert.ok(isLivePath("/live"));
  assert.ok(isLivePath("/live/"));
  assert.ok(!isLivePath("/units/a/live"));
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

test("after: an offset of zero or more, written before `before`", () => {
  assert.equal(parseAfter("?after=12"), 12);
  assert.equal(parseAfter("?after=0"), 0);
  assert.equal(parseAfter("?since=step"), null);
  assert.equal(parseAfter("?after=-1"), null);
  assert.equal(parseAfter("?after=1.5"), null);
  assert.equal(parseAfter("?after=99999999999999999999"), null);
  assert.equal(listSearch({ after: 12 }), "?after=12");
  assert.equal(listSearch({ after: 12, before: 40 }), "?after=12&before=40");
  assert.equal(listSearch({ after: null, before: null }), "");
  assert.equal(listSearch({}), "");
});

test("template and live filters live in the search string", () => {
  assert.equal(parseTemplateParam("?template=Hello:Token"), "Hello:Token");
  assert.equal(parseTemplateParam(`?template=${encodeURIComponent("#sandtable-hello:Hello:Token")}`), "#sandtable-hello:Hello:Token");
  assert.equal(parseTemplateParam("?template="), null);
  assert.equal(parseTemplateParam(""), null);
  assert.equal(templateSearch("#a:B:C"), "?template=%23a%3AB%3AC");
  assert.equal(parseTemplateParam(templateSearch("#a:B:C")), "#a:B:C");
  assert.equal(templateSearch(null), "");
  assert.deepEqual(parseLiveFilter("?unit=bank-a&party=alice&template=Hello:Token"), {
    unit: "bank-a",
    party: "alice",
    template: "Hello:Token",
    showAutomation: false,
    workflow: null,
    step: null,
  });
  const none = { workflow: null, step: null };
  assert.deepEqual(parseLiveFilter(""), { unit: null, party: null, template: null, showAutomation: false, ...none });
  assert.deepEqual(parseLiveFilter("?unit=&party=bob"), { unit: null, party: "bob", template: null, showAutomation: false, ...none });
  const filter = { unit: "bank-a", party: null, template: "Hello:Token", showAutomation: true, ...none };
  assert.equal(liveSearch(filter), "?unit=bank-a&template=Hello%3AToken&automation=show");
  assert.deepEqual(parseLiveFilter(liveSearch(filter)), filter);
  assert.equal(liveSearch({ unit: null, party: null, template: null, showAutomation: false, ...none }), "");
  // A workflow, and one of its steps; a step without its workflow means nothing.
  const flow = { unit: null, party: null, template: null, showAutomation: false, workflow: "registry/transfer", step: "send" };
  assert.equal(liveSearch(flow), "?workflow=registry%2Ftransfer&step=send");
  assert.deepEqual(parseLiveFilter(liveSearch(flow)), flow);
  assert.deepEqual(parseLiveFilter("?step=send"), { unit: null, party: null, template: null, showAutomation: false, ...none });
});

test("network automation: hidden from the whole validator's lists unless the address says automation=show", () => {
  assert.equal(parseShowAutomation("?automation=show"), true);
  assert.equal(parseShowAutomation("?after=4&automation=show"), true);
  assert.equal(parseShowAutomation("?automation=hide"), false);
  assert.equal(parseShowAutomation(""), false);
  assert.equal(listSearch({ after: 12, before: 40, showAutomation: true }), "?after=12&before=40&automation=show");
  assert.equal(listSearch({ showAutomation: false }), "");
  assert.equal(parseShowAutomation(listSearch({ before: 40, showAutomation: true })), true);
  assert.equal(hidesAutomation(null, false), true);
  assert.equal(hidesAutomation(null, true), false);
  // A party's list shows what the party witnessed, automation or not.
  assert.equal(hidesAutomation(ALICE, false), false);
  assert.equal(describeHidden(0), "No network automation hidden");
  assert.equal(describeHidden(1), "1 network automation update hidden");
  assert.equal(describeHidden(12), "12 network automation updates hidden");
  // Hiding is part of the cache key, and the newest page keeps the unit's prefix either way.
  const prefix = ledgerKeys.latestPrefix("bank-a");
  assert.notEqual(ledgerKeys.updates("bank-a", null, null, null, true), ledgerKeys.updates("bank-a", null, null, null));
  assert.ok(ledgerKeys.updates("bank-a", null, null, 7, true).startsWith(prefix));
  assert.notEqual(ledgerKeys.updates("bank-a", null, 40, null, true), ledgerKeys.updates("bank-a", null, 40, null));
  const live = { unit: null, party: null, template: null, showAutomation: false, workflow: null, step: null };
  assert.notEqual(ledgerKeys.live(live), ledgerKeys.live({ ...live, showAutomation: true }));
  assert.notEqual(ledgerKeys.live(live), ledgerKeys.live({ ...live, workflow: "registry/mint" }));
});

test("cache keys: the newest page of a unit's lists shares a prefix that older pages do not", () => {
  const prefix = ledgerKeys.latestPrefix("bank-a");
  assert.ok(ledgerKeys.updates("bank-a", null, null).startsWith(prefix));
  assert.ok(ledgerKeys.updates("bank-a", ALICE, null).startsWith(prefix));
  assert.ok(!ledgerKeys.updates("bank-a", null, 40).startsWith(prefix));
  assert.ok(!ledgerKeys.updates("bank-ab", null, null).startsWith(prefix));
  assert.notEqual(ledgerKeys.contracts("bank-a", null, 4, null), ledgerKeys.contracts("bank-a", null, 4, "2"));
  assert.notEqual(ledgerKeys.contracts("bank-a", null, null, null, "A:B"), ledgerKeys.contracts("bank-a", null, null, null));
  // What follows the newest updates: lists after an offset, latest, a contract, a lineage.
  assert.ok(ledgerKeys.updates("bank-a", null, null, 7).startsWith(prefix));
  assert.notEqual(ledgerKeys.updates("bank-a", null, null, 7), ledgerKeys.updates("bank-a", null, null));
  assert.ok(!ledgerKeys.updates("bank-a", null, 40, 7).startsWith(prefix));
  assert.ok(ledgerKeys.latest("bank-a", "alice", 7).startsWith(prefix));
  assert.notEqual(ledgerKeys.latest("bank-a", "alice", 7), ledgerKeys.latest("bank-a", "alice", null));
  assert.ok(ledgerKeys.contract("bank-a", null, "00ab", null).startsWith(prefix));
  assert.ok(ledgerKeys.lineage("bank-a", null, "u1").startsWith(prefix));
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
    // Routes without a body take no body arguments: path ones, and the app filter in the query.
    if (command.route.method === "GET")
      assert.ok(
        command.arguments.every((a) => a.in === "path" || (a.in === "query" && a.name === "app")),
        command.name,
      );
  }
  for (const wanted of ["updates", "tx", "acs", "contract", "lineage", "ledger types", "ledger recent"]) assert.ok(names.has(wanted), wanted);
  // Every route has a command, so the CLI and the MCP server reach it.
  for (const route of routes)
    assert.ok(
      cliCommands.some((c) => c.route.path === route.path && c.route.method === route.method),
      route.path,
    );
});

// ---------------------------------------------------------------------------------------------
// Apps (PLAN.md v6, phase A8)

test("a settlement on the DEX's validator that moves the registry's holdings is between the two apps", () => {
  const apps = [
    { id: "registry", title: "Token registry", source: { kind: "path" as const, path: "r.json" }, validators: ["issuer"], parties: [], users: [], dars: [] },
    { id: "dex", title: "DEX", source: { kind: "path" as const, path: "d.json" }, validators: ["market"], parties: [], users: [], dars: [] },
  ];
  const env = { apps: [{ id: "registry", title: "Token registry", validators: ["issuer"], parties: { "registry-admin": "admin::1" }, users: [] }] };
  const filter = appFilterOf(apps, env, []);
  const header = {
    unit: "market",
    offset: 7,
    updateId: "u1",
    kind: "transaction" as const,
    synchronizerId: "s",
    recordTime: "2026-12-02T10:00:00Z",
    commandId: null,
    workflowId: null,
    templates: [],
    witnesses: ["dex-operator::2"],
    paidTrafficCost: null,
  };
  const events: LedgerEvent[] = [
    {
      kind: "exercised",
      eventId: "u1:0",
      contractId: "c0",
      templateId: "t",
      interfaceId: null,
      choice: "Settle",
      consuming: true,
      actingParties: ["dex-operator::2"],
      witnesses: ["dex-operator::2"],
      argument: null,
      result: null,
      children: ["u1:1"],
    },
    { kind: "created", eventId: "u1:1", contractId: "c1", templateId: "t", witnesses: [], signatories: ["admin::1"], observers: ["alice::3"], payload: null },
  ];
  assert.deepEqual(partiesOfUpdate({ header, events }).sort(), ["admin::1", "alice::3", "dex-operator::2"]);
  const apps1 = appsOfUpdate(filter, { units: ["market"], updates: [{ header, events }] });
  assert.deepEqual(apps1, ["registry", "dex"]);
  assert.equal(describeApps(apps1, filter.titleOf), "between Token registry and DEX");
  assert.equal(describeApps(["dex"], filter.titleOf), "DEX");
  assert.equal(describeApps([], filter.titleOf), null);
  assert.deepEqual(appsOfUpdate(filter, { units: ["bank-a"], parties: ["alice::3"] }), [], "a transfer between traders is in no app");
  // The live view knows the units an update was seen on: both apps' validators, so between them.
  assert.deepEqual(appsOfUpdate(filter, { units: ["bank-a", "issuer", "market"], parties: [] }), ["registry", "dex"]);
  // A topology update reaches every participant: the party whose hosting changed says whose it is.
  assert.deepEqual(appsOfUpdate(filter, { units: ["bank-a", "issuer", "market"], parties: ["admin::1"], kind: "topology" }), ["registry"]);
  assert.deepEqual(
    appsOfUpdate(filter, { units: ["issuer", "market"], updates: [{ header: { ...header, kind: "topology", witnesses: ["alice::3"] }, events: [] }] }),
    [],
  );
});
