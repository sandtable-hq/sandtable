import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerUpdate, VisibilityCell } from "@sandtable/model";
import { cliCommands } from "./cli.ts";
import {
  CELL_LEGEND,
  cellOf,
  compareRecordTimes,
  countCells,
  decideCell,
  describePrivacyEvent,
  describeTransaction,
  isPrivacyPath,
  MAX_PRIVACY_ROWS,
  NO_EVENTS_EXPLANATION,
  parsePrivacyIds,
  presentCell,
  privacyEvents,
  privacySearch,
  privacyUnits,
  rowResults,
  togglePick,
  withoutUpdate,
  withUpdates,
  type CellEvidence,
  type CellTransaction,
  type PrivacyRowResult,
} from "./privacy.ts";
import { ledgerRoutes, type PrivacyRow } from "./routes.ts";
import { ledgerKeys } from "./view.ts";

const ALICE = "alice::1220a";
const BOB = "bob::1220b";
const tx: CellTransaction = { updateId: "u1", synchronizerId: "global::1220", recordTime: "2026-11-30T12:00:00.500000Z" };

const update: LedgerUpdate = {
  header: {
    unit: "bank-a",
    offset: 7,
    updateId: "u1",
    kind: "transaction",
    synchronizerId: "global::1220",
    recordTime: tx.recordTime,
    commandId: null,
    workflowId: null,
    templates: ["p:M:T"],
    witnesses: [ALICE, BOB],
    paidTrafficCost: null,
  },
  events: [
    { kind: "created", eventId: "u1:0", contractId: "c", templateId: "p:M:T", witnesses: [ALICE, BOB], signatories: [ALICE], observers: [BOB], payload: {} },
    { kind: "archived", eventId: "u1:1", contractId: "d", templateId: "p:M:T", witnesses: [ALICE] },
  ],
};

function evidence(overrides: Partial<CellEvidence> = {}): CellEvidence {
  return {
    lookup: { kind: "not-found" },
    conversion: { kind: "offset", offset: 40 },
    firstUpdate: { kind: "known", recordTime: "2026-11-30T11:00:00Z" },
    hostedParties: [ALICE],
    unavailable: null,
    ...overrides,
  };
}

test("sees: the node returned the transaction, with its events and the hosted parties that witnessed them", () => {
  assert.deepEqual(decideCell(tx, evidence({ lookup: { kind: "found", update } })), { kind: "sees", parties: [ALICE], events: 2 });
  assert.deepEqual(decideCell(tx, evidence({ lookup: { kind: "found", update }, hostedParties: null })), { kind: "sees", parties: [ALICE, BOB], events: 2 });
});

test("no events: only when the node has no update, has reached the record time, and was linked by then", () => {
  assert.deepEqual(decideCell(tx, evidence()), { kind: "no-events" });
});

test("not linked then: the transaction is older than the participant's first update on the synchronizer", () => {
  const late = evidence({ firstUpdate: { kind: "known", recordTime: "2026-11-30T12:00:00.500001Z" }, conversion: { kind: "offset", offset: 1 } });
  assert.deepEqual(decideCell(tx, late), { kind: "not-linked-then" });
  // The same instant is not before it.
  assert.deepEqual(decideCell(tx, evidence({ firstUpdate: { kind: "known", recordTime: tx.recordTime } })), { kind: "no-events" });
});

test("unknown, with the reason, for everything else", () => {
  const cases: [Partial<CellEvidence>, RegExp][] = [
    [{ lookup: null, unavailable: "The validator is parked." }, /parked/],
    [{ lookup: null }, /not asked/],
    [{ lookup: { kind: "failed", reason: "connection refused" } }, /connection refused/],
    [{ conversion: { kind: "not-observed-yet" } }, /not reached that record time/],
    [{ conversion: { kind: "not-found" } }, /could not convert/],
    [{ conversion: { kind: "failed", reason: "unauthorized" } }, /unauthorized/],
    [{ conversion: null }, /not converted/],
    [{ firstUpdate: { kind: "unknown", reason: "history was pruned" } }, /pruned/],
    [{ firstUpdate: { kind: "none" } }, /no updates on that synchronizer/],
    [{ firstUpdate: { kind: "known", recordTime: "yesterday" } }, /^$/],
  ];
  for (const [overrides, reason] of cases) {
    const cell = decideCell(tx, evidence(overrides));
    if (reason.source === "^$") {
      // An unreadable first update time never decides "not linked then".
      assert.deepEqual(cell, { kind: "no-events" });
      continue;
    }
    assert.equal(cell.kind, "unknown", JSON.stringify(overrides));
    assert.match(cell.kind === "unknown" ? cell.reason : "", reason);
  }
});

test("record times compare exactly, past milliseconds and across offsets", () => {
  assert.ok(compareRecordTimes("2026-11-30T12:00:00.000001Z", "2026-11-30T12:00:00.000002Z") < 0);
  assert.equal(compareRecordTimes("2026-11-30T12:00:00.5Z", "2026-11-30T12:00:00.500000Z"), 0);
  assert.ok(compareRecordTimes("2026-11-30T13:00:00+01:00", "2026-11-30T12:00:00.1Z") < 0);
  assert.ok(Number.isNaN(compareRecordTimes("soon", "2026-11-30T12:00:00Z")));
});

test("cells are presented with careful wording for no events", () => {
  assert.match(presentCell({ kind: "no-events" }).text, /Part of the transaction may still have reached/);
  assert.equal(presentCell({ kind: "unknown", reason: "offline" }).tone, "unknown");
  assert.match(presentCell({ kind: "sees", parties: [ALICE], events: 1 }).text, /^1 event, for alice/);
});

test("sees: an update without events names its witnesses in the header", () => {
  const topology: LedgerUpdate = { header: { ...update.header, kind: "topology", witnesses: [BOB, ALICE] }, events: [] };
  assert.deepEqual(decideCell(tx, evidence({ lookup: { kind: "found", update: topology }, hostedParties: null })), {
    kind: "sees",
    parties: [ALICE, BOB],
    events: 0,
  });
});

test("every cell kind has a label, a tone, a glyph, and a line in the legend", () => {
  const cells: VisibilityCell[] = [
    { kind: "sees", parties: [], events: 0 },
    { kind: "no-events" },
    { kind: "not-linked-then" },
    { kind: "unknown", reason: "r" },
  ];
  assert.deepEqual(
    cells.map((cell) => {
      const p = presentCell(cell);
      return [p.label, p.tone, p.glyph];
    }),
    [
      ["sees", "ok", "dot"],
      ["no events", "neutral", "ring"],
      ["not linked then", "neutral", "square"],
      ["unknown", "unknown", "question"],
    ],
  );
  assert.match(presentCell(cells[0] as VisibilityCell).text, /0 events, for no hosted party/);
  assert.deepEqual(
    CELL_LEGEND.map((entry) => entry.kind),
    cells.map((cell) => cell.kind),
  );
  // The explanation on the screen names the fetch-only case and what "no events" does not claim.
  assert.match(NO_EVENTS_EXPLANATION, /Part of the transaction may still have reached it/);
  assert.match(NO_EVENTS_EXPLANATION, /only fetched a contract/);
});

test("events are listed with their kind, template, choice, and witnesses", () => {
  const events = privacyEvents([
    ...update.events,
    {
      kind: "exercised",
      eventId: "u1:2",
      contractId: "c",
      templateId: "p:M:T",
      interfaceId: null,
      choice: "Give",
      consuming: true,
      actingParties: [BOB],
      witnesses: [BOB],
      argument: {},
      result: null,
      children: [],
    },
  ]);
  assert.deepEqual(events[2], {
    eventId: "u1:2",
    kind: "exercised",
    templateId: "p:M:T",
    contractId: "c",
    choice: "Give",
    witnesses: [BOB],
  });
  assert.deepEqual(events.map(describePrivacyEvent), ["Created M:T", "Archived M:T", "Exercised Give on M:T"]);
});

function row(updateId: string, cells: [string, VisibilityCell][]): PrivacyRow {
  return {
    updateId,
    transaction: { kind: "transaction", synchronizerId: "global::1220", recordTime: tx.recordTime, source: { from: "node", unit: "bank-a" } },
    cells: cells.map(([unit, cell]) => ({ unit, kind: "validator", instanceId: `${unit}-1`, cell, events: [], offset: null, evidence: [] })),
    askedAt: "2026-11-30T13:00:00Z",
  };
}

test("the matrix: columns are every unit the rows name, in order, and a failed row adds none", () => {
  const results: PrivacyRowResult[] = [
    {
      updateId: "u1",
      row: row("u1", [
        ["global", { kind: "no-events" }],
        ["bank-a", { kind: "sees", parties: [ALICE], events: 1 }],
      ]),
      error: null,
    },
    { updateId: "u2", row: null, error: "The daemon could not be reached." },
    {
      updateId: "u3",
      row: row("u3", [
        ["bank-a", { kind: "unknown", reason: "offline" }],
        ["bank-c", { kind: "not-linked-then" }],
      ]),
      error: null,
    },
  ];
  assert.deepEqual(privacyUnits(results), ["global", "bank-a", "bank-c"]);
  assert.equal(cellOf(results[0]?.row as PrivacyRow, "bank-c"), null);
  assert.equal(cellOf(results[2]?.row as PrivacyRow, "bank-c")?.cell.kind, "not-linked-then");
  assert.deepEqual(countCells(results), { sees: 1, "no-events": 1, "not-linked-then": 1, unknown: 1 });
  assert.match(describeTransaction(results[0]?.row?.transaction ?? null), /^transaction on global::1220 at .*as bank-a's node returned it/);
  assert.match(describeTransaction(null), /No node returned this update/);
  assert.match(
    describeTransaction({ kind: "transaction", synchronizerId: "s", recordTime: tx.recordTime, source: { from: "index", unit: "bank-b" } }),
    /from the index of bank-b/,
  );
});

test("the privacy screen's location: /privacy with the update ids in the search string", () => {
  assert.ok(isPrivacyPath("/privacy"));
  assert.ok(isPrivacyPath("/privacy/"));
  assert.ok(!isPrivacyPath("/units/bank-a"));
  assert.ok(!isPrivacyPath("/privacy/x"));
  const ids = ["1220ab", "1220cd:x/y"];
  assert.equal(privacySearch([]), "");
  assert.deepEqual(parsePrivacyIds(privacySearch(ids)), ids);
  assert.deepEqual(parsePrivacyIds("?update=a&update=%20a%20&update=&update=b"), ["a", "b"]);
  assert.deepEqual(withUpdates(["a"], ["b", "a", " c "]), ["a", "b", "c"]);
  assert.deepEqual(withoutUpdate(["a", "b", "c"], "b"), ["a", "c"]);
  const many = Array.from({ length: MAX_PRIVACY_ROWS + 5 }, (_, i) => `u${i}`);
  assert.equal(withUpdates([], many).length, MAX_PRIVACY_ROWS);
  assert.equal(parsePrivacyIds(privacySearch(many)).length, MAX_PRIVACY_ROWS);
  assert.notEqual(ledgerKeys.privacy(["a", "b"]), ledgerKeys.privacy(["a"]));
});

test("the CLI has a privacy command on the privacy route", () => {
  const command = cliCommands.find((c) => c.name === "privacy");
  assert.ok(command);
  assert.equal(command.route, ledgerRoutes.privacy);
  assert.deepEqual(
    command.arguments.map((a) => [a.name, a.in, a.required]),
    [["updateId", "path", true]],
  );
});

test("rows from settled requests: a failed request is a row with its error, in the order asked", () => {
  const answered = row("u1", [["bank-a", { kind: "no-events" }]]);
  const results = rowResults(
    ["u1", "u2"],
    [
      { status: "fulfilled", value: answered },
      { status: "rejected", reason: new Error("The daemon could not be reached.") },
    ],
    (error) => (error instanceof Error ? error.message : String(error)),
  );
  assert.deepEqual(results, [
    { updateId: "u1", row: answered, error: null },
    { updateId: "u2", row: null, error: "The daemon could not be reached." },
  ]);
});

test("picking an update for the privacy view toggles it, up to the limit", () => {
  assert.deepEqual(togglePick([], "a"), ["a"]);
  assert.deepEqual(togglePick(["a", "b"], "a"), ["b"]);
  const full = Array.from({ length: MAX_PRIVACY_ROWS }, (_, i) => `u${i}`);
  assert.deepEqual(togglePick(full, "one-more"), full);
  assert.equal(togglePick(full, "u0").length, MAX_PRIVACY_ROWS - 1);
});
