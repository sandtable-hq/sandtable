// Plans, approvals, and changes (PLAN.md section 7.4). Every change, from any source, becomes a
// plan. Safe steps run. Disruptive and destructive steps wait for an approval that names them and
// the spec revision.

import { z } from "zod";
import { UNIT_ID } from "./names.ts";
import { SeedDarPathSchema, SeedPartySchema, SeedUserSchema } from "./spec.ts";
import { PLAN_STATES, PLAN_STEP_STATES, RUN_INTENTS, STEP_CLASSES, type PlanState, type PlanStepState, type StepClass } from "./status.ts";

export interface Plan {
  id: string;
  title: string;
  // The spec revision the plan was made for. A new revision cancels approvals that have not started.
  specRevision: string;
  createdAt: string;
  state: PlanState;
  steps: PlanStep[];
  // Set when the layout says the plan restarts shared hosts. One plan is one restart.
  restart: PlanRestart | null;
  memory: MemoryEstimate | null;
  // Unit ids the plan creates or removes, so views can show them before they exist or after they go.
  adds: string[];
  removes: string[];
}

export interface PlanStep {
  id: string;
  class: StepClass;
  title: string;
  unit: string | null;
  // What it interrupts, for disruptive steps, and what it loses, for destructive ones.
  interrupts: string | null;
  loses: string | null;
  state: PlanStepState;
  // Why it failed, or why it is uncertain.
  detail: string | null;
  // When it last started running, so a client can say how long it has been running. Absent from
  // plans made before this field.
  startedAt?: string | null | undefined;
  // While it runs: what it waits for or does now, in a short phrase, such as "waiting for the SV
  // app, Scan". Null when it says nothing, and once it ends.
  progress?: string | null | undefined;
}

export interface PlanRestart {
  hosts: string[];
  expectedSeconds: number;
  // The step that restarts them.
  stepId: string;
}

export interface MemoryEstimate {
  beforeMiB: number;
  afterMiB: number;
  limitMiB: number;
}

// The run-time schema of a plan, for clients that receive one: `/api/plans` and the `plan` event
// topic. It parses to exactly the Plan interface (model.test.ts checks that the types are equal).
// Unknown fields are dropped.
export const PlanStepSchema = z.object({
  id: z.string(),
  class: z.enum(STEP_CLASSES),
  title: z.string(),
  unit: z.string().nullable(),
  interrupts: z.string().nullable(),
  loses: z.string().nullable(),
  state: z.enum(PLAN_STEP_STATES),
  detail: z.string().nullable(),
  startedAt: z.string().nullable().optional(),
  progress: z.string().nullable().optional(),
});

export const PlanSchema = z.object({
  id: z.string(),
  title: z.string(),
  specRevision: z.string(),
  createdAt: z.string(),
  state: z.enum(PLAN_STATES),
  steps: z.array(PlanStepSchema),
  restart: z.object({ hosts: z.array(z.string()), expectedSeconds: z.number(), stepId: z.string() }).nullable(),
  memory: z.object({ beforeMiB: z.number(), afterMiB: z.number(), limitMiB: z.number() }).nullable(),
  adds: z.array(z.string()),
  removes: z.array(z.string()),
});

// Approves exactly the named steps of a plan made for exactly this spec revision.
export const ApprovalSchema = z.strictObject({
  specRevision: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1),
});
export type Approval = z.infer<typeof ApprovalSchema>;

// What to do with a step that ended uncertain: interrupted, with a probe that cannot tell whether it
// took effect (PLAN.md section 7.5). Such a step is never run again by itself.
//   rerun      run it again
//   mark-done  the user checked that its effect is there: record it as done and go on
//   reset      forget what state recorded about the step's unit, its seed entries, and cancel the
//              plan, so the next plan applies the unit's seed from the start
export const STEP_DECISIONS = ["rerun", "mark-done", "reset"] as const;
export type StepDecision = (typeof STEP_DECISIONS)[number];

export const DecisionSchema = z.strictObject({
  specRevision: z.string().min(1),
  decision: z.enum(STEP_DECISIONS),
});
export type Decision = z.infer<typeof DecisionSchema>;

const unitId = z.string().regex(UNIT_ID);

// Changes the UI and CLI make. The daemon writes them into the spec file, which gives a new
// revision, and returns the plan for it. Objects created through features are added to the spec
// only through the `adopt-*` changes (PLAN.md section 7.6).
//   adopt-user  adds the user to seed.users. When the seed already declares the same user on the
//               same unit, its rights are merged into that entry, each right once, and its primary
//               party, when the change names one, replaces the entry's.
//   adopt-dar   adds the DAR, or adds the change's units to the entry for the same path.
export const NetworkChangeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add-validator"), id: unitId, connects: z.array(unitId).min(1).optional() }),
  z.strictObject({ op: z.literal("remove-unit"), id: unitId }),
  z.strictObject({ op: z.literal("set-intent"), id: unitId, intent: z.enum(RUN_INTENTS) }),
  z.strictObject({ op: z.literal("adopt-party"), party: SeedPartySchema }),
  z.strictObject({ op: z.literal("adopt-user"), user: SeedUserSchema }),
  // A DAR is adopted from a file Sandtable stored, so always by path.
  z.strictObject({ op: z.literal("adopt-dar"), dar: SeedDarPathSchema }),
]);
export type NetworkChange = z.infer<typeof NetworkChangeSchema>;

export const ChangeRequestSchema = z.strictObject({
  // The spec revision the changes were made against. A different one on disk is a conflict.
  baseRevision: z.string().min(1),
  changes: z.array(NetworkChangeSchema).min(1),
});
export type ChangeRequest = z.infer<typeof ChangeRequestSchema>;
