// Plans as the network screen shows them: which plan is in view, what an approval names, how far a
// running plan is, and what cancelling does. Pure.

import type { Approval, Plan, PlanState, PlanStep } from "@sandtable/model";
import { shortRevision } from "@sandtable/model";

/** The oldest plan that waits for approval. */
export function pendingPlan(plans: readonly Plan[]): Plan | null {
  const waiting = plans.filter((p) => p.state === "awaiting-approval");
  waiting.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return waiting[0] ?? null;
}

/** The plan that is running, if any. Each network has one operation queue. */
export function activePlan(plans: readonly Plan[]): Plan | null {
  return plans.find((p) => p.state === "running") ?? null;
}

/** The plan in view: the one the person keeps in view, else the running one, else the one waiting. */
export function planInView(plans: readonly Plan[], pinnedId: string | null): Plan | null {
  const pinned = pinnedId === null ? undefined : plans.find((p) => p.id === pinnedId);
  return pinned ?? activePlan(plans) ?? pendingPlan(plans);
}

/** Replaces the plan with the same id, or appends it. */
export function upsertPlan(plans: readonly Plan[] | undefined, plan: Plan): Plan[] {
  const list = plans ?? [];
  return list.some((p) => p.id === plan.id) ? list.map((p) => (p.id === plan.id ? plan : p)) : [...list, plan];
}

/** Newest first. */
export function recentPlans(plans: readonly Plan[], limit = 6): Plan[] {
  return [...plans].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, limit);
}

/** Plans that changed state between two lists, for notifications. */
export function planTransitions(before: readonly Plan[], after: readonly Plan[]): Array<{ plan: Plan; from: PlanState | null }> {
  const previous = new Map(before.map((p) => [p.id, p.state]));
  return after.filter((p) => previous.get(p.id) !== p.state).map((plan) => ({ plan, from: previous.get(plan.id) ?? null }));
}

export function isFinished(plan: Pick<Plan, "state">): boolean {
  return plan.state === "done" || plan.state === "failed" || plan.state === "cancelled";
}

export function hasDestructive(plan: Pick<Plan, "steps">): boolean {
  return plan.steps.some((s) => s.class === "destructive");
}

const STATE_TITLES: Record<PlanState, string> = {
  "awaiting-approval": "Plan waiting for approval",
  running: "Running plan",
  done: "Plan done",
  failed: "Plan failed",
  cancelled: "Plan cancelled",
};

export function planPanelTitle(plan: Pick<Plan, "state">): string {
  return STATE_TITLES[plan.state];
}

// ---------------------------------------------------------------------------------------------
// Approval

/** The steps an approval of this plan names: every step that waits for one. */
export function approvalSteps(plan: Plan): PlanStep[] {
  return plan.steps.filter((s) => s.state === "awaiting-approval");
}

/** The approval for every step of the plan that waits for one, for the plan's spec revision. */
export function approvalFor(plan: Plan): Approval {
  return { specRevision: plan.specRevision, steps: approvalSteps(plan).map((s) => s.id) };
}

/** "Approves 2 steps of plan plan-0008, made for spec revision 8c1d4e0b7f3a:" */
export function describeApproval(plan: Plan): string {
  const count = approvalSteps(plan).length;
  return `Approves ${count === 1 ? "1 step" : `${count} steps`} of plan ${plan.id}, made for spec revision ${shortRevision(plan.specRevision)}:`;
}

/** Why the plan cannot be approved right now, or null when it can. */
export function approvalBlocked(plan: Plan, specRevision: string, plans: readonly Plan[]): string | null {
  if (plan.state !== "awaiting-approval") return null;
  if (plan.specRevision !== specRevision) return "The spec changed since this plan was made, so an approval of it is refused. Make a new plan from the spec.";
  if (approvalSteps(plan).length === 0) return "No step of this plan waits for approval.";
  const running = activePlan(plans);
  if (running) return `Plan “${running.title}” is running. Approve this one when it is done.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Progress

export interface PlanProgress {
  total: number;
  // Steps that ended: done, failed, uncertain, or cancelled.
  ended: number;
  done: number;
  running: PlanStep | null;
  failed: PlanStep[];
  uncertain: PlanStep[];
  // One sentence for people.
  summary: string;
}

export function planProgress(plan: Plan): PlanProgress {
  const total = plan.steps.length;
  const count = (state: PlanStep["state"]) => plan.steps.filter((s) => s.state === state).length;
  const done = count("done");
  const failed = plan.steps.filter((s) => s.state === "failed");
  const uncertain = plan.steps.filter((s) => s.state === "uncertain");
  const ended = done + failed.length + uncertain.length + count("cancelled");
  const running = plan.steps.find((s) => s.state === "running") ?? null;
  const position = running ? plan.steps.indexOf(running) + 1 : null;
  let summary: string;
  if (plan.state === "awaiting-approval") summary = `${total === 1 ? "1 step" : `${total} steps`}, waiting for approval.`;
  else if (plan.state === "done") summary = `All ${total} steps done.`;
  else if (plan.state === "failed") summary = `${done} of ${total} steps done. ${failed.length + uncertain.length === 1 ? "A step" : "Steps"} did not finish.`;
  else if (plan.state === "cancelled") summary = `Cancelled after ${done} of ${total} steps.`;
  else if (running && position !== null) summary = `Step ${position} of ${total}: ${running.title}.`;
  else summary = `${done} of ${total} steps done.`;
  return { total, ended, done, running, failed, uncertain, summary };
}

/**
 * "Restarting for 35 seconds, about 90 expected." Past the expected time it says so, without claiming a
 * failure. The plan has no start times, so the clock starts when the screen sees the step running;
 * `joinedLate` says the step was already running when the screen first saw the plan.
 */
export function describeRestartClock(elapsedMs: number, expectedSeconds: number, joinedLate = false): string {
  const elapsed = Math.max(0, Math.round(elapsedMs / 1000));
  const base = `Restarting for ${joinedLate ? "at least " : ""}${elapsed} ${elapsed === 1 ? "second" : "seconds"}, about ${expectedSeconds} expected.`;
  return elapsed > expectedSeconds ? `${base} Slower than expected: the daemon waits until its deadline, then rolls back if the nodes are not ready.` : base;
}

// ---------------------------------------------------------------------------------------------
// Cancel

/** What cancelling the plan does, stated before it is asked for. */
export function cancelLines(plan: Plan): string[] {
  const lines: string[] = [];
  if (plan.state === "awaiting-approval") {
    lines.push("Nothing of this plan has run, and nothing runs now.");
  } else if (plan.state === "running") {
    lines.push("Steps that have not started are cancelled.");
    lines.push("The step that runs now finishes, or the daemon stops it at a safe point. A destructive step that has started is carried to completion.");
    if (plan.restart) {
      const restart = plan.steps.find((s) => s.id === plan.restart?.stepId);
      if (restart?.state === "done" || restart?.state === "running") {
        lines.push("The shared processes have restarted with the new configuration, or are restarting. Cancelling does not undo that.");
      }
    }
  }
  lines.push("The change stays in sandtable.json, so the spec differs from what runs until a new plan is made from it or the change is undone.");
  return lines;
}
