// Plan presentation: step classes, step states, and the sentences a plan shows
// before it runs. Pure, so it is tested without a browser.
//
// PROVISIONAL: `StepClass` and `PlanStepState` mirror PLAN.md sections 7.4 and
// 7.5 until packages/contracts exists.

import type { Tone } from "./status.ts";

export const STEP_CLASSES = ["safe", "disruptive", "destructive"] as const;
export type StepClass = (typeof STEP_CLASSES)[number];

export interface ClassPresentation {
  label: string;
  tone: Tone;
  /** From PLAN.md section 7.4. */
  meaning: string;
}

const CLASS_PRESENTATION: Record<StepClass, ClassPresentation> = {
  safe: { label: "safe", tone: "ok", meaning: "Adds something, interrupts nothing." },
  disruptive: { label: "disruptive", tone: "warn", meaning: "Interrupts, loses no data." },
  destructive: { label: "destructive", tone: "danger", meaning: "Loses data." },
};

export function presentClass(stepClass: StepClass): ClassPresentation {
  return CLASS_PRESENTATION[stepClass];
}

export const PLAN_STEP_STATES = ["pending", "awaiting-approval", "running", "done", "failed", "uncertain", "cancelled"] as const;
export type PlanStepState = (typeof PLAN_STEP_STATES)[number];

const STEP_STATE_PRESENTATION: Record<PlanStepState, { label: string; tone: Tone }> = {
  pending: { label: "pending", tone: "neutral" },
  "awaiting-approval": { label: "awaiting approval", tone: "warn" },
  running: { label: "running", tone: "busy" },
  done: { label: "done", tone: "ok" },
  failed: { label: "failed", tone: "danger" },
  uncertain: { label: "uncertain", tone: "attention" },
  cancelled: { label: "cancelled", tone: "neutral" },
};

export function presentStepState(state: PlanStepState): { label: string; tone: Tone } {
  return STEP_STATE_PRESENTATION[state];
}

/** The part of a step the plan sentences need. */
export interface ClassifiedStep {
  class: StepClass;
  title: string;
  /** What this step interrupts. A disruptive step should say. */
  interrupts?: string | null | undefined;
  /** What this step deletes. A destructive step should say. */
  loses?: string | null | undefined;
}

/** A restart of the shared processes, as the layout reports it for a plan. */
export interface SharedRestart {
  /** The host processes that restart, for example canton and splice. */
  hosts: readonly string[];
  /** How long nodes are away, in seconds. */
  expectedSeconds: number;
}

export interface MemoryEstimate {
  beforeMiB: number;
  afterMiB: number;
  /** Memory available to Docker. */
  limitMiB: number;
}

const SEVERITY: Record<StepClass, number> = { safe: 0, disruptive: 1, destructive: 2 };

/** The most severe class among the steps. A plan with no steps is safe. */
export function worstClass(steps: readonly Pick<ClassifiedStep, "class">[]): StepClass {
  let worst: StepClass = "safe";
  for (const step of steps) {
    if (SEVERITY[step.class] > SEVERITY[worst]) worst = step.class;
  }
  return worst;
}

/** Disruptive and destructive steps wait for an approval. Safe steps do not. */
export function needsApproval(step: Pick<ClassifiedStep, "class">): boolean {
  return step.class !== "safe";
}

export function countByClass(steps: readonly Pick<ClassifiedStep, "class">[]): Record<StepClass, number> {
  const counts: Record<StepClass, number> = { safe: 0, disruptive: 0, destructive: 0 };
  for (const step of steps) counts[step.class] += 1;
  return counts;
}

/** "a", "a and b", "a, b, and c". */
export function joinNames(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

/** A rough duration for people: "about 45 seconds", "about 90 seconds", "about 3 minutes". */
export function formatApproxSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "a moment";
  if (seconds < 10) return "a few seconds";
  if (seconds < 120) return `about ${Math.round(seconds / 5) * 5} seconds`;
  const minutes = Math.round(seconds / 60);
  return `about ${minutes} minutes`;
}

/** The sentence every plan that restarts the shared processes shows (PLAN.md section 6.8). */
export function describeRestart(restart: SharedRestart): string {
  const hosts = joinNames(restart.hosts);
  const noun = restart.hosts.length === 1 ? "process" : "processes";
  const pronoun = restart.hosts.length === 1 ? "it" : "them";
  return `This restarts the shared ${noun} ${hosts}. ` + `Every node in ${pronoun} is away for ${formatApproxSeconds(restart.expectedSeconds)}. Data is kept.`;
}

/** "5 steps: 4 safe, 1 disruptive." */
export function summarizeSteps(steps: readonly Pick<ClassifiedStep, "class">[]): string {
  const counts = countByClass(steps);
  const parts = STEP_CLASSES.filter((c) => counts[c] > 0).map((c) => `${counts[c]} ${c}`);
  const noun = steps.length === 1 ? "step" : "steps";
  if (parts.length === 0) return "No steps.";
  return `${steps.length} ${noun}: ${parts.join(", ")}.`;
}

/**
 * What will be interrupted or lost, stated before a plan runs (AGENTS.md,
 * Correctness). One line per consequence. A disruptive or destructive step
 * that does not say what it costs still gets a line, so nothing runs silently.
 */
export function consequences(steps: readonly ClassifiedStep[], restart?: SharedRestart | null): string[] {
  const lines: string[] = [];
  if (restart) lines.push(describeRestart(restart));
  for (const step of steps) {
    if (step.class === "destructive") {
      lines.push(step.loses ? `${step.title}: loses ${step.loses}.` : `${step.title}: loses data. The plan does not say which.`);
    } else if (step.class === "disruptive" && !restart) {
      lines.push(step.interrupts ? `${step.title}: interrupts ${step.interrupts}.` : `${step.title}: interrupts running nodes. The plan does not say which.`);
    } else if (step.class === "disruptive" && step.interrupts) {
      lines.push(`${step.title}: interrupts ${step.interrupts}.`);
    }
  }
  return lines;
}

/** Memory in GiB with one decimal, the unit Docker Desktop shows. */
export function formatMiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GiB`;
}

export function describeMemory(estimate: MemoryEstimate): string {
  const verb = estimate.afterMiB >= estimate.beforeMiB ? "grows" : "shrinks";
  return (
    `Estimated memory ${verb} from ${formatMiB(estimate.beforeMiB)} to ${formatMiB(estimate.afterMiB)}, ` +
    `of ${formatMiB(estimate.limitMiB)} available to Docker.`
  );
}

/** The share of Docker's memory the plan would use, clamped to 0..1. */
export function memoryShare(estimate: MemoryEstimate): number {
  if (estimate.limitMiB <= 0) return 1;
  return Math.min(1, Math.max(0, estimate.afterMiB / estimate.limitMiB));
}
