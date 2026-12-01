import assert from "node:assert/strict";
import { test } from "node:test";
import type { UpdateHeader } from "@sandtable/model";
import { contractSights, describeStepEvent, liveMatches, mergeLive, presentContractState, presentSight } from "./lifecycle.ts";
import type { PrivacyRow } from "./routes.ts";
import { parseTemplateRef, resolveTemplateRef } from "./templates.ts";

const ALICE = "alice::1220a";
const BOB = "bob::1220b";

function header(unit: string, offset: number, updateId: string, overrides: Partial<UpdateHeader> = {}): UpdateHeader {
  return {
    unit,
    offset,
    updateId,
    kind: "transaction",
    synchronizerId: "sync::1",
    recordTime: `2026-11-30T12:00:${String(offset).padStart(2, "0")}Z`,
    commandId: null,
    workflowId: null,
    templates: ["p:Hello:Token"],
    witnesses: [ALICE],
    paidTrafficCost: null,
    ...overrides,
  };
}

test("which validators see a contract, from the privacy row of the transaction that created it", () => {
  const row: PrivacyRow = {
    updateId: "u1",
    transaction: null,
    askedAt: "2026-11-30T12:00:00Z",
    cells: [
      {
        unit: "bank-a",
        kind: "validator",
        instanceId: "a-1",
        cell: { kind: "sees", parties: [ALICE], events: 2 },
        events: [
          { eventId: "u1:0", kind: "created", templateId: "p:Hello:Token", contractId: "c1", choice: null, witnesses: [ALICE] },
          { eventId: "u1:1", kind: "created", templateId: "p:Hello:Token", contractId: "c2", choice: null, witnesses: [ALICE] },
        ],
        offset: 4,
        evidence: [],
      },
      {
        unit: "bank-b",
        kind: "validator",
        instanceId: "b-1",
        cell: { kind: "sees", parties: [BOB], events: 1 },
        events: [{ eventId: "u1:1", kind: "created", templateId: "p:Hello:Token", contractId: "c2", choice: null, witnesses: [BOB] }],
        offset: 9,
        evidence: [],
      },
      { unit: "global", kind: "sv", instanceId: "g-1", cell: { kind: "no-events" }, events: [], offset: null, evidence: [] },
      { unit: "bank-c", kind: "validator", instanceId: "c-1", cell: { kind: "not-linked-then" }, events: [], offset: null, evidence: [] },
      { unit: "bank-d", kind: "validator", instanceId: "d-1", cell: { kind: "unknown", reason: "parked" }, events: [], offset: null, evidence: [] },
    ],
  };
  assert.deepEqual(contractSights(row, "c1"), [
    { unit: "bank-a", kind: "holds", parties: [ALICE], offset: 4 },
    { unit: "bank-b", kind: "transaction-only", events: 1, offset: 9 },
    { unit: "global", kind: "no-events" },
    { unit: "bank-c", kind: "not-linked-then" },
    { unit: "bank-d", kind: "unknown", reason: "parked" },
  ]);
  assert.equal(contractSights(row, "c2")[1]?.kind, "holds");
  for (const sight of contractSights(row, "c1")) assert.ok(presentSight(sight).label.length > 0);
  assert.equal(presentSight({ unit: "x", kind: "unknown", reason: "parked" }).tone, "unknown");
});

test("a contract's state is said with what it rests on", () => {
  assert.match(presentContractState({ kind: "active", atOffset: 12 }, "bank-a").text, /offset 12, read from the node's active contracts/);
  assert.equal(presentContractState({ kind: "archived" }, "bank-a").label, "archived");
  assert.match(presentContractState({ kind: "not-a-stakeholder", witnesses: [ALICE] }, "bank-c").text, /bank-c does not see what happens to it next/);
  assert.equal(presentContractState({ kind: "unknown", reason: "x" }, "bank-a").tone, "unknown");
  assert.equal(
    describeStepEvent({ contractId: "c", templateId: "p:Hello:Token", kind: "exercised", choice: "Offer", consuming: true }),
    "Exercised Offer on Hello:Token",
  );
  assert.equal(describeStepEvent({ contractId: "c", templateId: "p:Hello:Token", kind: "created", choice: null, consuming: false }), "Created Hello:Token");
});

test("live rows: one per update id across units, newest first, filtered as the server filtered", () => {
  let rows = mergeLive([], [header("bank-a", 1, "u1"), header("bank-a", 2, "u2", { witnesses: [ALICE, BOB] })], 10);
  assert.deepEqual(
    rows.map((row) => row.updateId),
    ["u2", "u1"],
  );
  // The same update arrives from bank-b at its own offset.
  rows = mergeLive(rows, [header("bank-b", 7, "u2", { witnesses: [BOB], recordTime: "2026-11-30T12:00:02Z" })], 10);
  assert.deepEqual(rows[0]?.seenOn, [
    { unit: "bank-a", offset: 2 },
    { unit: "bank-b", offset: 7 },
  ]);
  assert.deepEqual(rows[0]?.witnesses, [ALICE, BOB]);
  rows = mergeLive(rows, [header("bank-a", 3, "u3"), header("bank-a", 4, "u4")], 3);
  assert.deepEqual(
    rows.map((row) => row.updateId),
    ["u4", "u3", "u2"],
  );

  const template = resolveTemplateRef(parseTemplateRef("Hello:Token")!, null);
  assert.ok(liveMatches(header("bank-a", 1, "u1"), { unit: null, party: null, template: null }));
  assert.ok(liveMatches(header("bank-a", 1, "u1"), { unit: "bank-a", party: ALICE, template }));
  assert.ok(!liveMatches(header("bank-a", 1, "u1"), { unit: "bank-b", party: null, template: null }));
  assert.ok(!liveMatches(header("bank-a", 1, "u1"), { unit: null, party: BOB, template: null }));
  assert.ok(!liveMatches(header("bank-a", 1, "u1", { templates: ["p:Hello:Offer"] }), { unit: null, party: null, template }));
});
