// What the daemon keeps about each plan, in .sandtable/<network>/plans.json: the plan as the API
// shows it, the spec it was made for, and the decisions it was built from. The steps of a plan are
// a function of its spec and decisions, so an operation interrupted by a crash is rebuilt exactly
// and resumed. The journal says how far it got.

import { PLAN_STATES, PLAN_STEP_STATES, RUN_INTENTS, STEP_CLASSES, type Plan, type NetworkSpec, type StepClass, type RunIntent } from "@sandtable/model";
import { z } from "zod";

export interface ChangeCost {
  restarts: string[];
  expectedSeconds: number;
  class: StepClass;
}

// One prepare, apply, settle sequence. A network's first start needs two: the sv unit first, then
// the validators, which need onboarding secrets from the running SV (PLAN.md section 6.2).
export interface Round {
  joins: string[];
  leaves: string[];
  apply: boolean;
  // Check Docker, memory, and ports before starting hosts that are not running.
  preflight: boolean;
  cost: ChangeCost;
}

export interface PlanDecisions {
  // Set when the plan creates the network.
  network: { instanceId: string; createdAt: string } | null;
  // New unit instances, with the port block each gets.
  creates: { id: string; kind: "sv" | "validator"; instanceId: string; block: number }[];
  // Run intents to record, and the class of recording each: it is approved with the change it causes.
  intents: { id: string; intent: RunIntent; class: StepClass }[];
  rounds: Round[];
  // Unit instances to remove. What they contributed is kept here, because the instance leaves state
  // before the plan ends.
  // No onboarding secret: plans.json keeps no secrets, and releasing a unit's data does not need it.
  removals: { id: string; kind: "sv" | "validator"; instanceId: string; block: number }[];
  // Stop every host: the sv unit's intent is stopped.
  stop: boolean;
  // Units whose seed is applied after the rounds: parties, then users, then DARs (section 7.6).
  seeds: string[];
  // Units whose participant is disconnected from its synchronizers after the rounds (PLAN.md
  // section 6.7): those this plan takes offline, and those whose intent is offline when the plan
  // starts or restarts the hosts, which connects every participant again by itself.
  offline: string[];
  // Units this plan brings back online: connected to their synchronizers again, and only then
  // recorded as running, so a failure leaves them offline with the action still offered.
  online: string[];
  // Delete the network: every container, volume, and Docker network of its Compose projects, and
  // then what state records of it (PLAN.md section 7.4, "Destroy the network"). Absent: false.
  destroy?: boolean | undefined;
}

export interface PlanRecord {
  plan: Plan;
  spec: NetworkSpec;
  decisions: PlanDecisions;
  // The operation that runs the plan. Set when it starts.
  operationId: string | null;
  // Step ids approved so far.
  approved: string[];
  // Run intents the change asked for, carried into a plan that replaces this one before it starts.
  requestedIntents: Record<string, RunIntent>;
  // Set when the change that made the plan removed units from the spec: the spec as it was before,
  // and the units removed. Cancelling the plan puts them back.
  restoreOnCancel?: { before: unknown; removed: string[] } | undefined;
}

const id = z.string().min(1);
const kind = z.enum(["sv", "validator"]);
const stepClass = z.enum(STEP_CLASSES);

const CostSchema = z.strictObject({ restarts: z.array(z.string()), expectedSeconds: z.number(), class: stepClass });

export const PlanDecisionsSchema = z.strictObject({
  network: z.strictObject({ instanceId: id, createdAt: z.string() }).nullable(),
  creates: z.array(z.strictObject({ id, kind, instanceId: id, block: z.number().int().nonnegative() })),
  intents: z.array(z.strictObject({ id, intent: z.enum(RUN_INTENTS), class: stepClass })),
  rounds: z.array(z.strictObject({ joins: z.array(id), leaves: z.array(id), apply: z.boolean(), preflight: z.boolean(), cost: CostSchema })),
  // Plans written before secrets were left out may still hold one: it is read and dropped.
  removals: z.array(
    z
      .strictObject({ id, kind, instanceId: id, block: z.number().int().nonnegative(), secret: z.string().nullable().optional() })
      .transform(({ secret: _secret, ...rest }) => rest),
  ),
  stop: z.boolean(),
  seeds: z.array(id).default([]),
  // Plans written before units could be offline have neither.
  offline: z.array(id).default([]),
  online: z.array(id).default([]),
  // Plans written before a network could be destroyed have none.
  destroy: z.boolean().optional(),
});

export const PlanSchema = z.strictObject({
  id,
  title: z.string(),
  specRevision: z.string(),
  createdAt: z.string(),
  state: z.enum(PLAN_STATES),
  steps: z.array(
    z.strictObject({
      id,
      class: stepClass,
      title: z.string(),
      unit: z.string().nullable(),
      interrupts: z.string().nullable(),
      loses: z.string().nullable(),
      state: z.enum(PLAN_STEP_STATES),
      detail: z.string().nullable(),
      // Added later: plans saved before have neither.
      startedAt: z.string().nullable().optional(),
      progress: z.string().nullable().optional(),
    }),
  ),
  restart: z.strictObject({ hosts: z.array(z.string()), expectedSeconds: z.number(), stepId: z.string() }).nullable(),
  memory: z.strictObject({ beforeMiB: z.number(), afterMiB: z.number(), limitMiB: z.number() }).nullable(),
  adds: z.array(z.string()),
  removes: z.array(z.string()),
});

// The spec is checked again with the model's parseSpec when the file is loaded.
export const PlanRecordSchema = z.strictObject({
  plan: PlanSchema,
  spec: z.unknown(),
  decisions: PlanDecisionsSchema,
  operationId: z.string().nullable(),
  approved: z.array(z.string()),
  requestedIntents: z.record(z.string(), z.enum(RUN_INTENTS)),
  restoreOnCancel: z.strictObject({ before: z.unknown(), removed: z.array(id) }).optional(),
});

export const PlansFileSchema = z.strictObject({
  plansVersion: z.literal(1),
  plans: z.array(PlanRecordSchema),
});

export type PlansFile = z.infer<typeof PlansFileSchema>;

export const FINAL_PLAN_STATES: readonly Plan["state"][] = ["done", "failed", "cancelled"];

export function isFinal(plan: Plan): boolean {
  return FINAL_PLAN_STATES.includes(plan.state);
}

const ORDER: Record<StepClass, number> = { safe: 0, disruptive: 1, destructive: 2 };

export function maxClass(classes: StepClass[]): StepClass {
  return classes.reduce<StepClass>((highest, next) => (ORDER[next] > ORDER[highest] ? next : highest), "safe");
}
