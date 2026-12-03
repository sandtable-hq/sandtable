// The web app's TypeScript program checks this file, and its types have no Node built-ins. Tests run
// under Node, so they name Node's types themselves.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plan, PlanStep } from "@sandtable/model";
import { sampleAddPlan, sampleRemovePlan, SAMPLE_REVISION } from "../shared/fixtures.ts";
import {
  activePlan,
  approvalBlocked,
  approvalFor,
  approvalSteps,
  cancelLines,
  describeApproval,
  describeRestartClock,
  hasDestructive,
  isFinished,
  pendingPlan,
  planInView,
  planPanelTitle,
  planProgress,
  planTransitions,
  recentPlans,
  upsertPlan,
} from "./plans.ts";

const add = sampleAddPlan(["bank-c", "bank-d", "bank-e"]);
const remove = sampleRemovePlan("bank-a");

function withStates(plan: Plan, state: Plan["state"], states: Record<string, PlanStep["state"]>): Plan {
  return { ...plan, state, steps: plan.steps.map((s) => ({ ...s, state: states[s.id] ?? s.state })) };
}

test("adding three validators is one plan with one restart, and its approval names that one step", () => {
  assert.deepEqual(add.adds, ["bank-c", "bank-d", "bank-e"]);
  assert.equal(add.steps.filter((s) => s.title.startsWith("Restart")).length, 1);
  assert.deepEqual(approvalFor(add), { specRevision: SAMPLE_REVISION, steps: ["s5"] });
  assert.equal(describeApproval(add), "Approves 1 step of plan plan-0008, made for spec revision 8c1d4e0b7f3a:");
});

test("a removal's approval names the restart and the destructive step, and nothing else", () => {
  assert.deepEqual(
    approvalSteps(remove).map((s) => `${s.id}:${s.class}`),
    ["s2:disruptive", "s4:destructive"],
  );
  assert.equal(hasDestructive(remove), true);
  assert.equal(hasDestructive(add), false);
  assert.match(remove.steps.find((s) => s.class === "destructive")?.loses ?? "", /databases participant-bank-a and validator-bank-a, the onboarding secret/);
  assert.equal(describeApproval(remove), "Approves 2 steps of plan plan-0009, made for spec revision 8c1d4e0b7f3a:");
});

test("an approval is refused before it is sent when the revision moved or another plan runs", () => {
  assert.equal(approvalBlocked(add, SAMPLE_REVISION, [add]), null);
  assert.match(approvalBlocked(add, "other", [add]) ?? "", /^The spec changed since this plan was made/);
  assert.match(approvalBlocked(add, SAMPLE_REVISION, [add, { ...remove, state: "running" }]) ?? "", /“Remove validator bank-a” is running/);
  assert.equal(approvalBlocked({ ...add, state: "running" }, "other", []), null, "only a waiting plan is approved");
});

test("the plan in view is the one kept in view, else the running one, else the oldest waiting one", () => {
  const older = { ...add, id: "plan-0001", createdAt: "2026-11-30T11:00:00Z" };
  const done = { ...remove, id: "plan-0002", state: "done" as const };
  assert.equal(pendingPlan([add, older])?.id, "plan-0001");
  assert.equal(activePlan([add]), null);
  assert.equal(planInView([add, older], null)?.id, "plan-0001");
  assert.equal(planInView([add, { ...remove, state: "running" }], null)?.id, "plan-0009");
  assert.equal(planInView([add, done], "plan-0002")?.id, "plan-0002");
  assert.equal(planInView([add], "gone")?.id, "plan-0008", "a plan kept in view that no longer exists falls back");
  assert.equal(planInView([done], null), null, "a finished plan is shown only when kept in view");
});

test("plans are replaced by id, listed newest first, and their state changes are found", () => {
  const running = { ...add, state: "running" as const };
  assert.deepEqual(
    upsertPlan([add, remove], running).map((p) => `${p.id}:${p.state}`),
    ["plan-0008:running", "plan-0009:awaiting-approval"],
  );
  assert.deepEqual(
    upsertPlan(undefined, add).map((p) => p.id),
    ["plan-0008"],
  );
  assert.deepEqual(
    recentPlans([add, remove], 5).map((p) => p.id),
    ["plan-0009", "plan-0008"],
  );
  assert.deepEqual(
    planTransitions([add], [{ ...add, state: "done" }]).map((t) => [t.plan.state, t.from]),
    [["done", "awaiting-approval"]],
  );
  assert.deepEqual(planTransitions([add], [add]), []);
  assert.deepEqual(
    planTransitions([], [add]).map((t) => t.from),
    [null],
  );
  assert.equal(isFinished({ state: "failed" }), true);
  assert.equal(isFinished({ state: "running" }), false);
  assert.equal(planPanelTitle({ state: "awaiting-approval" }), "Plan waiting for approval");
});

test("progress follows the step states as plan events arrive", () => {
  assert.equal(planProgress(add).summary, "6 steps, waiting for approval.");
  const restarting = withStates(add, "running", { s1: "done", s2: "done", s3: "done", s4: "done", s5: "running" });
  const progress = planProgress(restarting);
  assert.deepEqual([progress.done, progress.ended, progress.total, progress.running?.id], [4, 4, 6, "s5"]);
  assert.equal(progress.summary, "Step 5 of 6: Restart the shared processes with the new configuration.");
  const failed = withStates(add, "failed", { s1: "done", s2: "done", s3: "done", s4: "done", s5: "done", s6: "failed" });
  assert.equal(planProgress(failed).summary, "5 of 6 steps done. A step did not finish.");
  assert.deepEqual(
    planProgress(failed).failed.map((s) => s.id),
    ["s6"],
  );
  const done = withStates(add, "done", Object.fromEntries(add.steps.map((s) => [s.id, "done"])));
  assert.equal(planProgress(done).summary, "All 6 steps done.");
  const cancelled = withStates(add, "cancelled", { s1: "done", s2: "cancelled", s3: "cancelled", s4: "cancelled", s5: "cancelled", s6: "cancelled" });
  assert.equal(planProgress(cancelled).summary, "Cancelled after 1 of 6 steps.");
});

test("the restart clock compares the time so far with the expected time, and never calls it a failure", () => {
  assert.equal(describeRestartClock(35_400, 90), "Restarting for 35 seconds, about 90 expected.");
  assert.equal(describeRestartClock(1000, 90), "Restarting for 1 second, about 90 expected.");
  assert.equal(describeRestartClock(5000, 90, true), "Restarting for at least 5 seconds, about 90 expected.");
  assert.match(
    describeRestartClock(120_000, 90),
    /^Restarting for 120 seconds, about 90 expected\. Slower than expected\. The daemon waits until its deadline/,
  );
});

test("cancelling says what stops, what finishes anyway, and that the spec keeps the change", () => {
  const waiting = cancelLines(add);
  assert.equal(waiting[0], "None of this plan has run, and nothing will run.");
  assert.match(waiting.at(-1) ?? "", /The change stays in sandtable\.json/);
  const midRestart = cancelLines(withStates(add, "running", { s1: "done", s5: "running" }));
  assert.ok(midRestart.includes("Steps that have not started are cancelled."));
  assert.ok(midRestart.some((l) => /A destructive step that has started runs to completion/.test(l)));
  assert.ok(midRestart.some((l) => /Cancelling does not undo that/.test(l)));
  const early = cancelLines(withStates(add, "running", { s1: "running" }));
  assert.ok(!early.some((l) => /Cancelling does not undo that/.test(l)), "before the restart there is nothing to undo");
});
