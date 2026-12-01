import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuideAnswer } from "../shared/types.ts";
import { changeText, guideView, initialOpenStep, linkOf, stepStatus, updatesAfterPath } from "./guide-view.ts";

const SOURCE = `# Hello

Intro with [the network](sandtable:/network).

## Before you start

Open it.

## 1. Issue

[Tx](sandtable:/ledger/units/bank-a/updates/latest?since=step) and [the app](sandtable:app/hello).

## 2. Offer

[Tx](sandtable:/ledger/units/bank-b/updates/latest?since=step)
`;

function answer(fields: Partial<GuideAnswer> = {}): GuideAnswer {
  return {
    path: "GUIDE.md",
    source: SOURCE,
    problem: null,
    steps: [],
    current: null,
    marks: {},
    marksProblem: null,
    changes: {},
    apps: { hello: "http://127.0.0.1:26300/" },
    approval: "approved",
    ...fields,
  };
}

test("the panel shows the guide's steps with their marks, and which one is current", () => {
  const mark = { at: "2026-12-01T10:00:00.000Z", offsets: { "bank-a": 41 } };
  const view = guideView(
    answer({ current: "1-issue", marks: { "1-issue": mark }, changes: { "1-issue": [{ unit: "bank-a", after: 41, updates: 1, atLeast: false, lag: null }] } }),
  );
  assert.ok(view !== null);
  assert.equal(view.guide.title, "Hello");
  assert.deepEqual(
    view.steps.map((step) => [step.id, step.index, step.current, step.mark !== null, step.changes.length]),
    [
      ["before-you-start", 0, false, false, 0],
      ["1-issue", 1, true, true, 1],
      ["2-offer", 2, false, false, 0],
    ],
  );
  assert.equal(guideView(answer({ source: null, problem: "GUIDE.md does not exist" })), null);
});

test("the open step: the current one, else the first not started, else the first", () => {
  const view = (fields: Partial<GuideAnswer>) => guideView(answer(fields))?.steps ?? [];
  const mark = { at: "2026-12-01T10:00:00.000Z", offsets: {} };
  assert.equal(initialOpenStep(view({ current: "2-offer", marks: { "2-offer": mark } })), "2-offer");
  assert.equal(initialOpenStep(view({ marks: { "before-you-start": mark } })), "1-issue");
  assert.equal(initialOpenStep(view({ marks: { "before-you-start": mark, "1-issue": mark, "2-offer": mark } })), "before-you-start");
  assert.equal(initialOpenStep([]), null);
});

test("a step's links take its marks; links outside a step and in steps not started drop since=step", () => {
  const steps = guideView(answer({ marks: { "1-issue": { at: "x", offsets: { "bank-a": 41 } } } }))?.steps ?? [];
  const apps = { hello: "http://127.0.0.1:26300/" };
  assert.deepEqual(linkOf("sandtable:/ledger/units/bank-a/updates/latest?since=step", steps[1] ?? null, apps), {
    kind: "screen",
    path: "/ledger/units/bank-a/updates/latest?after=41",
  });
  assert.deepEqual(linkOf("sandtable:/ledger/units/bank-b/updates/latest?since=step", steps[2] ?? null, apps), {
    kind: "screen",
    path: "/ledger/units/bank-b/updates/latest",
  });
  assert.deepEqual(linkOf("sandtable:/ledger/units/bank-a?since=step", null, apps), { kind: "screen", path: "/ledger/units/bank-a" });
  assert.deepEqual(linkOf("sandtable:app/hello", steps[1] ?? null, apps), { kind: "app", id: "hello", url: "http://127.0.0.1:26300/" });
});

test("what a step says about itself and about what changed since", () => {
  const now = Date.parse("2026-12-01T10:05:00.000Z");
  assert.equal(stepStatus({ mark: null }, now), "Not started");
  assert.equal(stepStatus({ mark: { at: "2026-12-01T10:00:00.000Z", offsets: {} } }, now), "Started 5 minutes ago");
  assert.equal(changeText({ unit: "bank-a", after: 4, updates: 0, atLeast: false, lag: null }), "no updates yet");
  assert.equal(changeText({ unit: "bank-a", after: 4, updates: 1, atLeast: false, lag: null }), "1 update");
  assert.equal(changeText({ unit: "bank-a", after: 4, updates: 1000, atLeast: true, lag: null }), "at least 1000 updates");
  assert.equal(changeText({ unit: "bank-a", after: 4, updates: 2, atLeast: false, lag: "catching-up" }), "2 updates (its collector is catching-up)");
  assert.equal(changeText({ unit: "bank-a", after: 4, updates: 0, atLeast: false, lag: "unknown" }), "unknown: no collector reads it now");
  assert.equal(updatesAfterPath("bank-a", 41), "/ledger/units/bank-a?after=41");
});
