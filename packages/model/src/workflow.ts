// Workflow specs: the designed steps of a Daml workflow, such as a delivery versus payment, written
// for the Workflows screen to draw and to match the network's transactions against (PLAN.md section
// 18, milestone W). Agents write most of them, so the format is strict and checked in full: every
// template, interface, and choice is named in full, every step has an id, and the board's layout is
// Sandtable's, never the file's.
//
// A workflow spec is its own file, `sandtable-workflow/v1`, listed in the `workflows` of the app spec
// it belongs to. Reading them takes two steps, so every problem is reported at once:
//
//   1. `parseWorkflowFile` checks one file's shape and its own rules: names, references between its
//      roles and steps, and a flow that starts somewhere and ends in an outcome.
//   2. `resolveWorkflows` checks the rules across files, against the resolved network: one id per
//      workflow in an app, disclosed contracts served by apps of the network, and pinned parties
//      the network seeds.
//
// The names of templates, interfaces, and choices are checked against the DARs by the Workflows
// feature, which reads them; the model only checks how they are written.

import { z } from "zod";
import { APP_ID, APP_ID_RULE, PARTY_ALIAS, PARTY_ALIAS_RULE } from "./names.ts";
import type { AppSource, FileParseResult, FileProblem, ResolvedNetwork } from "./spec-v2.ts";
import type { Problem } from "./spec.ts";

export const WORKFLOW_API_VERSION = "sandtable-workflow/v1";

// The ids of a workflow, its roles, its steps, and their legs.
export const WORKFLOW_NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const WORKFLOW_NAME_RULE = "1 to 40 lowercase letters, digits, or hyphens, starting with a letter";

// A template or interface by its package name, which stays the same across versions of a package:
// #<package-name>:<Module>:<Entity>.
export const DAML_REF = /^#[A-Za-z0-9][A-Za-z0-9._-]*:[A-Z][A-Za-z0-9_']*(\.[A-Z][A-Za-z0-9_']*)*:[A-Za-z_][A-Za-z0-9_']*(\.[A-Za-z_][A-Za-z0-9_']*)*$/;
export const DAML_REF_RULE =
  "a template or interface by package name, #<package-name>:<Module>:<Entity>, such as #splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation";
export const CHOICE_NAME = /^[A-Za-z_][A-Za-z0-9_']*$/;
export const CHOICE_NAME_RULE = "a choice's name, such as AllocationFactory_Allocate";
// A field of a contract's arguments or of an interface's view, through records: settlement.settlementRef.id.
export const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_']*(\.[A-Za-z_][A-Za-z0-9_']*)*$/;
export const FIELD_PATH_RULE = "record fields joined by dots, such as allocation.settlement.settlementRef.id";

// What the board has room for. Longer text is cut on the board, so the file is refused instead.
export const WORKFLOW_LIMITS = {
  workflowTitle: 48,
  roleTitle: 24,
  stepTitle: 24,
  summary: 280,
  contract: 48,
  deadline: 80,
  // Six role colors and the neutral one for a seventh and beyond, and room for a few more.
  roles: 12,
} as const;

const name = z.string().regex(WORKFLOW_NAME, { error: `an id is ${WORKFLOW_NAME_RULE}` });
const damlRef = z.string().regex(DAML_REF, { error: `use ${DAML_REF_RULE}` });
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max, { error: `at most ${max} characters, so it fits on the board` });

// A choice exercised on a template's contract or through an interface. Exactly one of the two is
// named; the rules check it, so the message says which.
export const WorkflowExerciseSchema = z.strictObject({
  template: damlRef.optional(),
  interface: damlRef.optional(),
  choice: z.string().regex(CHOICE_NAME, { error: `use ${CHOICE_NAME_RULE}` }),
});

export const WorkflowCreateSchema = z.strictObject({ template: damlRef });

// A contract a command takes in disclosed, and the app whose API hands it out, such as a registry's
// AllocationFactory.
export const WorkflowDisclosedSchema = z.strictObject({
  contract: text(WORKFLOW_LIMITS.contract),
  from: z.string().regex(APP_ID, { error: `an app id is ${APP_ID_RULE}` }),
});

// A role a party plays, such as the buyer. Each run binds it to the party that acted in it, unless
// `party` pins it to an alias the network seeds.
export const WorkflowRoleSchema = z.strictObject({
  id: name,
  title: text(WORKFLOW_LIMITS.roleTitle),
  party: z
    .string()
    .regex(PARTY_ALIAS, { error: `a party alias is ${PARTY_ALIAS_RULE}` })
    .optional(),
});

// A value as the JSON Ledger API writes it: Text, Party, Int64, and Numeric as strings, Bool as a
// boolean, and an Optional's None as null. Records and lists are reached through `field`.
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

// A condition a transaction meets to be a step: a field of the choice's argument, or of the
// contract the step exercises a choice on or creates, has one value or one of several. It tells
// apart steps that take the same action, such as a burn and a transfer that both exercise
// TransferFactory_Transfer, and differ only in the receiver. Approved for W2 on 2026-12-03.
export const WorkflowConditionSchema = z.strictObject({
  field: z.string().regex(FIELD_PATH, { error: `use ${FIELD_PATH_RULE}` }),
  // Where the field is read. Defaults to the choice's argument for an exercise, and to the contract
  // created for a create.
  in: z.enum(["argument", "contract"]).optional(),
  equals: scalar.optional(),
  oneOf: z.array(scalar).min(1).optional(),
});

// A sub-action of a step's transaction, such as one leg of a settlement, with its own witnesses.
export const WorkflowLegSchema = z.strictObject({
  id: name,
  title: text(WORKFLOW_LIMITS.stepTitle),
  // Defaults to the step's actor.
  actor: name.optional(),
  create: WorkflowCreateSchema.optional(),
  exercise: WorkflowExerciseSchema.optional(),
  visibleTo: z.array(name).min(1),
  disclosed: z.array(WorkflowDisclosedSchema).optional(),
  where: z.array(WorkflowConditionSchema).min(1).optional(),
});

// How an outcome is reached without a step leading to it as its next: by a transaction of its own,
// such as withdrawing an allocation, or by a deadline passing.
export const WorkflowReachSchema = z.strictObject({
  actor: name.optional(),
  exercise: WorkflowExerciseSchema.optional(),
  deadline: text(WORKFLOW_LIMITS.deadline).optional(),
});

// A step is one transaction: who acts, what it creates or exercises, who is expected to see it, what
// comes in disclosed, its legs, and the steps that can come next. An outcome is where a run ends:
// `success` when the run did what the workflow is for, `other` when it ended another way.
export const WorkflowStepSchema = z.strictObject({
  id: name,
  title: text(WORKFLOW_LIMITS.stepTitle),
  summary: text(WORKFLOW_LIMITS.summary),
  actor: name.optional(),
  create: WorkflowCreateSchema.optional(),
  exercise: WorkflowExerciseSchema.optional(),
  visibleTo: z.array(name).optional(),
  disclosed: z.array(WorkflowDisclosedSchema).optional(),
  inside: z.array(WorkflowLegSchema).optional(),
  where: z.array(WorkflowConditionSchema).min(1).optional(),
  next: z.array(name).optional(),
  outcome: z.enum(["success", "other"]).optional(),
  reachedBy: z.array(WorkflowReachSchema).optional(),
});

// A field whose value is the same in every transaction of one run, such as a settlement's reference.
// Runs are grouped by the transactions' workflow id first, then by these keys, then by contract
// lineage (PLAN.md decision 41).
export const WorkflowRunKeySchema = z.strictObject({
  template: damlRef.optional(),
  interface: damlRef.optional(),
  field: z.string().regex(FIELD_PATH, { error: `use ${FIELD_PATH_RULE}` }),
});

export const WorkflowFileShape = z.strictObject({
  apiVersion: z.literal(WORKFLOW_API_VERSION),
  id: name,
  title: text(WORKFLOW_LIMITS.workflowTitle),
  summary: text(WORKFLOW_LIMITS.summary),
  // In the order their colors are given.
  roles: z.array(WorkflowRoleSchema).min(1).max(WORKFLOW_LIMITS.roles),
  runs: z.strictObject({ keys: z.array(WorkflowRunKeySchema).min(1) }).optional(),
  steps: z.array(WorkflowStepSchema).min(1),
});

export type WorkflowExercise = z.infer<typeof WorkflowExerciseSchema>;
export type WorkflowCreate = z.infer<typeof WorkflowCreateSchema>;
export type WorkflowDisclosed = z.infer<typeof WorkflowDisclosedSchema>;
export type WorkflowRole = z.infer<typeof WorkflowRoleSchema>;
export type WorkflowLeg = z.infer<typeof WorkflowLegSchema>;
export type WorkflowCondition = z.infer<typeof WorkflowConditionSchema>;
export type WorkflowReach = z.infer<typeof WorkflowReachSchema>;
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export type WorkflowRunKey = z.infer<typeof WorkflowRunKeySchema>;
export type WorkflowFile = z.infer<typeof WorkflowFileShape>;
export type WorkflowFileInput = z.input<typeof WorkflowFileShape>;

/** What a step does: creates a contract, exercises a choice, or ends a run. */
export type WorkflowStepKind = "create" | "exercise" | "outcome";

export function stepKind(step: Pick<WorkflowStep, "outcome" | "create">): WorkflowStepKind {
  if (step.outcome !== undefined) return "outcome";
  return step.create !== undefined ? "create" : "exercise";
}

// ---------------------------------------------------------------------------------------------
// One file

/** Step 1: one workflow file's shape and its own rules. `file` names it in problems. */
export function parseWorkflowFile(input: unknown, file: string): FileParseResult<WorkflowFile> {
  const result = WorkflowFileShape.safeParse(input);
  if (!result.success)
    return { ok: false, problems: result.error.issues.map((issue) => ({ file, path: issue.path.map(String).join("."), message: issue.message })) };
  const problems: FileProblem[] = workflowProblems(result.data).map((problem) => ({ ...problem, file }));
  return problems.length === 0 ? { ok: true, value: result.data } : { ok: false, problems };
}

/** The rules of one workflow, each problem with its path: names, references, and the flow. */
export function workflowProblems(workflow: WorkflowFile): Problem[] {
  const problems: Problem[] = [];
  const roles = new Set<string>();
  workflow.roles.forEach((role, index) => {
    if (roles.has(role.id)) problems.push({ path: `roles.${index}.id`, message: `role "${role.id}" is declared twice` });
    roles.add(role.id);
  });
  const role = (id: string | undefined, path: string) => {
    if (id !== undefined && !roles.has(id)) problems.push({ path, message: `no role has the id "${id}"; the roles are ${[...roles].join(", ")}` });
  };
  // A condition compares with one value or with several, and a create has no choice argument.
  const conditions = (owner: { create?: unknown; where?: WorkflowCondition[] | undefined }, path: string) =>
    owner.where?.forEach((condition, index) => {
      const at = `${path}.${index}`;
      if (Object.hasOwn(condition, "equals") === (condition.oneOf !== undefined))
        problems.push({ path: at, message: "a condition gives the value in equals, or the values in oneOf, and only one of them" });
      if (condition.in === "argument" && owner.create !== undefined)
        problems.push({ path: `${at}.in`, message: "a create has no choice argument: read the contract it creates, with in: contract" });
    });
  const exercise = (value: WorkflowExercise | undefined, path: string) => {
    if (value === undefined) return;
    if ((value.template === undefined) === (value.interface === undefined))
      problems.push({ path, message: "an exercise names the template or the interface the choice is on, and only one of them" });
  };

  // Ids of steps and legs share one space: the board and the matrix name a column by either.
  const ids = new Map<string, string>();
  const claim = (id: string, path: string) => {
    const first = ids.get(id);
    if (first !== undefined) problems.push({ path, message: `"${id}" is already the id of ${first}` });
    else ids.set(id, path.replace(/\.id$/, ""));
  };
  const steps = new Map(workflow.steps.map((step) => [step.id, step]));

  workflow.steps.forEach((step, index) => {
    const at = `steps.${index}`;
    claim(step.id, `${at}.id`);
    if (step.outcome !== undefined) {
      for (const field of ["actor", "create", "exercise", "visibleTo", "disclosed", "inside", "where", "next"] as const)
        if (step[field] !== undefined) problems.push({ path: `${at}.${field}`, message: `an outcome ends a run: it has no ${field}` });
      step.reachedBy?.forEach((reach, position) => {
        const where = `${at}.reachedBy.${position}`;
        const action = reach.actor !== undefined || reach.exercise !== undefined;
        if (action === (reach.deadline !== undefined))
          problems.push({ path: where, message: "an outcome is reached by an actor and an exercise, or by a deadline, and only one of them" });
        else if (action && (reach.actor === undefined || reach.exercise === undefined))
          problems.push({ path: where, message: "a transaction that reaches an outcome has an actor and an exercise" });
        role(reach.actor, `${where}.actor`);
        exercise(reach.exercise, `${where}.exercise`);
      });
      return;
    }
    if (step.reachedBy !== undefined)
      problems.push({ path: `${at}.reachedBy`, message: "only an outcome has reachedBy; a step is reached through the next of the steps before it" });
    if (step.actor === undefined) problems.push({ path: `${at}.actor`, message: "a step names the role that acts" });
    if ((step.create === undefined) === (step.exercise === undefined))
      problems.push({ path: at, message: "a step creates a contract or exercises a choice, and only one of them" });
    if (step.visibleTo === undefined || step.visibleTo.length === 0)
      problems.push({ path: `${at}.visibleTo`, message: "a step says which roles are expected to see it" });
    if (step.next === undefined || step.next.length === 0)
      problems.push({ path: `${at}.next`, message: "a step leads somewhere: name the steps that can come next, or make it an outcome" });
    role(step.actor, `${at}.actor`);
    exercise(step.exercise, `${at}.exercise`);
    step.visibleTo?.forEach((id, position) => role(id, `${at}.visibleTo.${position}`));
    step.inside?.forEach((leg, position) => {
      const where = `${at}.inside.${position}`;
      claim(leg.id, `${where}.id`);
      if ((leg.create === undefined) === (leg.exercise === undefined))
        problems.push({ path: where, message: "a leg creates a contract or exercises a choice, and only one of them" });
      role(leg.actor, `${where}.actor`);
      exercise(leg.exercise, `${where}.exercise`);
      leg.visibleTo.forEach((id, n) => role(id, `${where}.visibleTo.${n}`));
      conditions(leg, `${where}.where`);
    });
    conditions(step, `${at}.where`);
    const named = new Set<string>();
    step.next?.forEach((target, position) => {
      const where = `${at}.next.${position}`;
      if (target === step.id) problems.push({ path: where, message: "a step does not lead to itself" });
      else if (!steps.has(target)) problems.push({ path: where, message: `no step has the id "${target}"` });
      if (named.has(target)) problems.push({ path: where, message: `"${target}" is named twice` });
      named.add(target);
    });
  });

  workflow.runs?.keys.forEach((key, index) => {
    if ((key.template === undefined) === (key.interface === undefined))
      problems.push({ path: `runs.keys.${index}`, message: "a run key names the template or the interface whose field it reads, and only one of them" });
  });

  // The flow, once every reference is sound: it starts somewhere, reaches every step, and every step
  // can still end in an outcome.
  if (problems.length === 0) problems.push(...flowProblems(workflow));
  return problems;
}

function flowProblems(workflow: WorkflowFile): Problem[] {
  const problems: Problem[] = [];
  const index = new Map(workflow.steps.map((step, i) => [step.id, i]));
  const next = (id: string) => workflow.steps[index.get(id) ?? -1]?.next ?? [];
  const led = new Set(workflow.steps.flatMap((step) => step.next ?? []));
  const starts = workflow.steps.filter((step) => step.outcome === undefined && !led.has(step.id)).map((step) => step.id);
  if (!workflow.steps.some((step) => step.outcome !== undefined))
    problems.push({ path: "steps", message: "a workflow has at least one outcome, where its runs end" });
  if (starts.length === 0)
    problems.push({ path: "steps", message: "every step has a step before it, so no run can start: a workflow starts with a step nothing leads to" });

  const reached = new Set<string>();
  const queue = [...starts];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (reached.has(id)) continue;
    reached.add(id);
    queue.push(...next(id));
  }
  if (starts.length > 0)
    workflow.steps.forEach((step, i) => {
      if (!reached.has(step.id))
        problems.push({ path: `steps.${i}`, message: `no run reaches "${step.id}" from a first step: name it in the next of a step before it` });
    });

  // Which steps can still end in an outcome: the outcomes, then every step with a next among them.
  const ends = new Set(workflow.steps.filter((step) => step.outcome !== undefined).map((step) => step.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const step of workflow.steps)
      if (!ends.has(step.id) && (step.next ?? []).some((id) => ends.has(id))) {
        ends.add(step.id);
        grew = true;
      }
  }
  workflow.steps.forEach((step, i) => {
    if (!ends.has(step.id) && reached.has(step.id)) problems.push({ path: `steps.${i}.next`, message: `no outcome can be reached from "${step.id}"` });
  });
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Across files

/** A workflow file an app spec lists, with the app it belongs to. A path is relative to sandtable.json. */
export interface WorkflowSource {
  app: string;
  source: AppSource;
}

/** A workflow as Sandtable shows it: its file, and the app and file it comes from. */
export interface WorkflowDef extends WorkflowFile {
  app: string;
  source: AppSource;
}

/** One workflow file as the loader read it, in the order of the resolved network's `workflows`. Null when it could not be read. */
export interface LoadedWorkflow {
  input: unknown;
}

/** A workflow file's name in problems: its path relative to sandtable.json, or its URL. */
export function workflowFileName(source: AppSource): string {
  return source.kind === "url" ? source.url : source.path;
}

/** Step 2: every workflow file, and the rules across them and the network. */
export function resolveWorkflows(
  network: Pick<ResolvedNetwork, "apps" | "spec" | "workflows">,
  loaded: readonly (LoadedWorkflow | null)[],
): FileParseResult<WorkflowDef[]> {
  if (loaded.length !== network.workflows.length)
    throw new Error(`resolveWorkflows needs one entry per workflow file: ${network.workflows.length}, given ${loaded.length}`);
  const problems: FileProblem[] = [];
  const apps = new Set(network.apps.map((app) => app.id));
  const aliases = new Set(network.spec.seed.parties.map((party) => party.alias));
  const seen = new Map<string, string>();
  const defs: WorkflowDef[] = [];
  let complete = true;
  network.workflows.forEach((entry, index) => {
    const file = workflowFileName(entry.source);
    const read = loaded[index];
    if (read === null || read === undefined) {
      complete = false;
      return;
    }
    const parsed = parseWorkflowFile(read.input, file);
    if (!parsed.ok) {
      problems.push(...parsed.problems);
      return;
    }
    const workflow = parsed.value;
    const key = `${entry.app}/${workflow.id}`;
    const first = seen.get(key);
    if (first !== undefined) problems.push({ file, path: "id", message: `app ${entry.app} already has a workflow "${workflow.id}", in ${first}` });
    else seen.set(key, file);
    workflow.roles.forEach((role, i) => {
      if (role.party !== undefined && !aliases.has(role.party))
        problems.push({ file, path: `roles.${i}.party`, message: `the network seeds no party with the alias "${role.party}"` });
    });
    const served = (list: readonly WorkflowDisclosed[] | undefined, path: string) =>
      list?.forEach((item, i) => {
        if (!apps.has(item.from))
          problems.push({ file, path: `${path}.${i}.from`, message: `the network has no app "${item.from}"; its apps are ${[...apps].join(", ") || "none"}` });
      });
    workflow.steps.forEach((step, i) => {
      served(step.disclosed, `steps.${i}.disclosed`);
      step.inside?.forEach((leg, n) => served(leg.disclosed, `steps.${i}.inside.${n}.disclosed`));
    });
    defs.push({ ...workflow, app: entry.app, source: entry.source });
  });
  if (problems.length > 0 || !complete) return { ok: false, problems };
  return { ok: true, value: defs };
}
