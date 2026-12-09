// A workflow spec as the screen draws it: the board's roles, steps, and links, the matrix's columns
// and cells, and the screen's addresses. Plain data in the shapes @sandtable/ui's WorkflowBoard and
// WorkflowMatrix take. Pure, so it is tested without a browser.

import { stepKind, type WorkflowCondition, type WorkflowDef, type WorkflowStep } from "@sandtable/model";
import { matchableStep } from "@sandtable/workflow-match";
import { splitDamlRef } from "./names.ts";

export interface BoardRole {
  id: string;
  label: string;
  party: string | null;
}

/** A sub-action of a step's transaction: what it does, who acts, and who is expected to see it. */
export interface BoardLeg {
  id: string;
  title: string;
  kind: "create" | "exercise";
  action: string | null;
  /** The leg's own actor, else the step's. */
  actor: string | null;
  seenBy: string[];
}

export interface BoardStep {
  id: string;
  title: string;
  kind: "create" | "exercise" | "outcome";
  actor: string | null;
  action: string | null;
  seenBy: number | null;
  disclosed: number | null;
  legs: BoardLeg[] | null;
  conditions: number | null;
  ending?: "success" | "other";
}

export interface BoardLink {
  from: string;
  to: string;
  alternative: boolean;
}

export interface Board {
  roles: BoardRole[];
  steps: BoardStep[];
  links: BoardLink[];
}

/** A condition in words: the field, where it is read, and the values it may have, as JSON. */
export interface ConditionWords {
  field: string;
  /** "the argument" for the choice's argument, "the contract" for the contract exercised on or created. */
  where: "the argument" | "the contract";
  values: string[];
}

export function conditionWords(condition: WorkflowCondition, owner: Pick<WorkflowStep, "create">): ConditionWords {
  const read = condition.in ?? (owner.create !== undefined ? "contract" : "argument");
  const values = Object.hasOwn(condition, "equals") ? [condition.equals] : (condition.oneOf ?? []);
  return { field: condition.field, where: read === "argument" ? "the argument" : "the contract", values: values.map((value) => JSON.stringify(value ?? null)) };
}

/** What a step does, in a few characters: the choice it exercises, or the template it creates without its package. */
export function actionOf(step: Pick<WorkflowStep, "create" | "exercise">): string | null {
  if (step.exercise !== undefined) return step.exercise.choice;
  if (step.create !== undefined) return splitDamlRef(step.create.template).entity;
  return null;
}

/**
 * The board of a workflow. A link to an outcome that is not a success is a way out of the main
 * path, drawn dashed.
 */
export function boardOf(workflow: WorkflowDef): Board {
  const outcome = new Map(workflow.steps.map((step) => [step.id, step.outcome]));
  return {
    roles: workflow.roles.map((role) => ({ id: role.id, label: role.title, party: role.party ?? null })),
    steps: workflow.steps.map((step): BoardStep => {
      const kind = stepKind(step);
      const disclosed = (step.disclosed?.length ?? 0) + (step.inside ?? []).reduce((sum, leg) => sum + (leg.disclosed?.length ?? 0), 0);
      return {
        id: step.id,
        title: step.title,
        kind,
        actor: step.actor ?? null,
        action: actionOf(step),
        seenBy: step.visibleTo?.length ?? null,
        disclosed: disclosed > 0 ? disclosed : null,
        legs:
          step.inside?.map((leg) => ({
            id: leg.id,
            title: leg.title,
            kind: leg.create !== undefined ? "create" : "exercise",
            action: actionOf(leg),
            actor: leg.actor ?? step.actor ?? null,
            seenBy: leg.visibleTo,
          })) ?? null,
        conditions: step.where?.length ?? null,
        ...(step.outcome === undefined ? {} : { ending: step.outcome }),
      };
    }),
    links: workflow.steps.flatMap((step) => (step.next ?? []).map((to) => ({ from: step.id, to, alternative: outcome.get(to) === "other" }))),
  };
}

export interface MatrixColumn {
  id: string;
  title: string;
  /** The title is the step's choice or template, shown as code. */
  code?: boolean;
  /** What the column stands for, as its tooltip. */
  hint?: string;
  /** The step whose legs this column and its neighbors are. */
  group: string | null;
  /** The step a click on the column selects. */
  step: string;
}

export type MatrixCell = "acts" | "sees" | "none";

/**
 * The matrix's columns: a step that is not an outcome, or for a step with legs, its root action and
 * each leg, grouped under its title.
 */
export function matrixColumns(workflow: WorkflowDef): MatrixColumn[] {
  return workflow.steps.flatMap((step): MatrixColumn[] => {
    if (step.outcome !== undefined) return [];
    if (step.inside === undefined || step.inside.length === 0) return [{ id: step.id, title: step.title, group: null, step: step.id }];
    const action = actionOf(step);
    return [
      {
        id: step.id,
        title: action ?? step.title,
        ...(action === null ? {} : { code: true }),
        hint: `The step's own ${step.create ? "create" : "exercise"}${action === null ? "" : `, ${action}`}: who submits it, and who is expected to see any part of the transaction`,
        group: step.title,
        step: step.id,
      },
      ...step.inside.map((leg) => ({ id: leg.id, title: leg.title, group: step.title, step: step.id })),
    ];
  });
}

/** What a role does at a column: acts in it, sees it, or does not see it, as the spec expects. */
export function matrixCell(workflow: WorkflowDef, role: string, column: string): MatrixCell {
  for (const step of workflow.steps) {
    if (step.id === column) return step.actor === role ? "acts" : step.visibleTo?.includes(role) ? "sees" : "none";
    const leg = step.inside?.find((item) => item.id === column);
    if (leg !== undefined) return (leg.actor ?? step.actor) === role ? "acts" : leg.visibleTo.includes(role) ? "sees" : "none";
  }
  return "none";
}

// ---------------------------------------------------------------------------------------------
// Addresses: /workflows, /workflows/<app>/<id>, and ?step=<id> for the step in the details.

export interface WorkflowLocation {
  app: string | null;
  id: string | null;
  step: string | null;
}

export function parseWorkflowPath(rest: string, search: string): WorkflowLocation {
  const [app, id] = rest
    .split("/")
    .filter((part) => part !== "")
    .map((part) => decodeURIComponent(part));
  const step = new URLSearchParams(search).get("step");
  return { app: app ?? null, id: id ?? null, step: step === "" ? null : step };
}

/**
 * The Ledger's Live view, which lives at /ledger/live, filtered to the transactions matched to a
 * workflow, or to one step of it (phase W2). Null for a step no transaction is matched to: an outcome
 * reached only by a deadline.
 */
export function transactionsHref(workflow: Pick<WorkflowDef, "app" | "id">, step?: WorkflowStep): string | null {
  if (step !== undefined && !matchableStep(step)) return null;
  const params = new URLSearchParams({ workflow: `${workflow.app}/${workflow.id}` });
  if (step !== undefined) params.set("step", step.id);
  return `/ledger/live?${params.toString()}`;
}

export function workflowPath(app: string, id: string, step?: string | null): string {
  return `/${encodeURIComponent(app)}/${encodeURIComponent(id)}${step ? `?step=${encodeURIComponent(step)}` : ""}`;
}

/** The step the details show: the one asked for, else the first step that is not an outcome. */
export function selectedStep(workflow: WorkflowDef, asked: string | null): WorkflowStep | null {
  return workflow.steps.find((step) => step.id === asked) ?? workflow.steps.find((step) => step.outcome === undefined) ?? workflow.steps[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// The picker: every workflow as a card, grouped by app in the order the network lists the apps.

export interface PickerCard {
  app: string;
  id: string;
  title: string;
  summary: string;
  /** Role ids, in color order. */
  roles: string[];
  /** Steps that are not outcomes. */
  steps: number;
  outcomes: number;
  /** Problems of this spec's file, such as a name the DARs lack. */
  problems: number;
}

export interface PickerGroup {
  app: string;
  cards: PickerCard[];
}

export function pickerGroups(workflows: readonly WorkflowDef[], problems: readonly { file?: string | undefined }[]): PickerGroup[] {
  const groups: PickerGroup[] = [];
  for (const workflow of workflows) {
    const file = workflow.source.kind === "url" ? workflow.source.url : workflow.source.path;
    const card: PickerCard = {
      app: workflow.app,
      id: workflow.id,
      title: workflow.title,
      summary: workflow.summary,
      roles: workflow.roles.map((role) => role.id),
      steps: workflow.steps.filter((step) => step.outcome === undefined).length,
      outcomes: workflow.steps.filter((step) => step.outcome !== undefined).length,
      problems: problems.filter((problem) => problem.file === file).length,
    };
    const group = groups.find((item) => item.app === workflow.app);
    if (group) group.cards.push(card);
    else groups.push({ app: workflow.app, cards: [card] });
  }
  return groups;
}
