// What started an update: its root actions in one participant's view, and in the live view the
// submitting participant's view when it is there.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEvent } from "@sandtable/model";
import { mergeLive, rootActions, startedBy, type LedgerHeader } from "./index.ts";

const exercised = (eventId: string, choice: string, actingParties: string[], children: string[] = [], interfaceId: string | null = null): LedgerEvent => ({
  kind: "exercised",
  eventId,
  contractId: `c-${eventId}`,
  templateId: "pkg:Main:Iou",
  interfaceId,
  choice,
  consuming: true,
  actingParties,
  witnesses: [],
  argument: {},
  result: null,
  children,
});
const created = (eventId: string, signatories: string[]): LedgerEvent => ({
  kind: "created",
  eventId,
  contractId: `c-${eventId}`,
  templateId: "pkg:Main:Offer",
  witnesses: [],
  signatories,
  observers: [],
  payload: {},
});

test("the root actions: exercises with their acting parties, creates with their signatories, each once, and none caused by another", () => {
  const roots = rootActions([
    exercised("u:0", "Settle", ["venue"], ["u:1", "u:2"], "pkg:Api:Settlement"),
    exercised("u:1", "Transfer", ["registry"]),
    created("u:2", ["registry"]),
    created("u:3", ["alice", "alice"]),
    exercised("u:4", "Settle", ["venue"], [], "pkg:Api:Settlement"),
    { kind: "archived", eventId: "u:5", contractId: "c", templateId: "pkg:Main:Iou", witnesses: [] },
  ]);
  assert.deepEqual(roots, [
    { choice: "Settle", templateId: "pkg:Main:Iou", interfaceId: "pkg:Api:Settlement", parties: ["venue"] },
    { choice: null, templateId: "pkg:Main:Offer", interfaceId: null, parties: ["alice"] },
  ]);
  assert.deepEqual(startedBy(roots), ["venue", "alice"]);
  assert.deepEqual(rootActions([]), []);
});

test("live rows take the roots of the submitting participant, the one that reports paid traffic, else the first unit's", () => {
  const header = (unit: string, offset: number, choice: string, paid: number | null, roots = true): LedgerHeader => ({
    unit,
    offset,
    updateId: "u",
    kind: "transaction",
    synchronizerId: "s",
    recordTime: "2026-12-03T10:00:00Z",
    commandId: null,
    workflowId: null,
    templates: [],
    witnesses: [],
    paidTrafficCost: paid,
    ...(roots ? { roots: [{ choice, templateId: "pkg:Main:Iou", interfaceId: null, parties: [unit] }] } : {}),
  });
  const leg = header("registry", 4, "Transfer", null);
  const submitted = header("dex", 9, "Settle", 5104);
  const [first] = mergeLive([], [leg, submitted], 10);
  assert.equal(first?.roots?.unit, "dex");
  assert.equal(first?.roots?.actions[0]?.choice, "Settle");
  const [kept] = mergeLive([], [submitted, header("bank", 2, "Transfer", null)], 10);
  assert.equal(kept?.roots?.unit, "dex");
  const [unknown] = mergeLive([], [header("bank", 2, "x", null, false)], 10);
  assert.equal(unknown?.roots, null);
});
