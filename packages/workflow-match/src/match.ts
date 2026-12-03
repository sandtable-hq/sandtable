// Matches the network's transactions to the steps of workflow specs (PLAN.md milestone W, phase W2;
// decisions 41, 45 to 47). Pure, so it is tested without a node: the caller reads the updates and
// passes them in, oldest first, one participant at a time.
//
// A transaction is matched on one participant's view of it:
//
//   1. Each root event, one no other exercise in the view caused, is compared with the steps' actions:
//      a create of the step's template, or an exercise of its choice on its template or through its
//      interface. Packages are compared by name, so every version of a package matches.
//   2. A step's conditions (`where`) leave out the steps whose fields do not have their values.
//   3. Lineage leaves out the steps that cannot come after the step that created the contract the
//      event exercises, when Sandtable saw that contract created.
//   4. What is left is the match. Several steps left: the event is unplaced, listed under each, never
//      guessed. The events a matched root caused are compared with its step's legs the same way.
//
// The contracts a matched event created remember its steps, so the next steps of the run are placed
// by lineage when their transactions come.

import type { LedgerEvent, LedgerUpdate, WorkflowCondition, WorkflowDef, WorkflowExercise, WorkflowStep } from "@sandtable/model";

/** A step, or a leg of one, of a workflow of an app. */
export interface StepRef {
  app: string;
  workflow: string;
  step: string;
  leg: string | null;
}

/** How an event was placed: by its action alone, after conditions, or after lineage. */
export type MatchHow = "action" | "condition" | "lineage";

export interface EventMatch {
  eventId: string;
  /** One step when it is placed; several when it is unplaced. */
  refs: StepRef[];
  how: MatchHow;
}

export interface UpdateMatch {
  updateId: string;
  offset: number;
  /** The events that matched a step or a leg, roots first. Empty when none did. */
  events: EventMatch[];
}

/** Package names by package id, from the participant's package list. Null for a package it does not know. */
export type PackageNameOf = (packageId: string) => string | null;

interface Action {
  kind: "create" | "exercise";
  pkg: string;
  entity: string;
  byInterface: boolean;
  choice: string | null;
  where: readonly WorkflowCondition[];
}

interface Target {
  ref: StepRef;
  action: Action;
  /** The steps of the same workflow whose next names this one: lineage keeps a target only after one of them. */
  previous: readonly string[];
  /** The legs of a step, compared with the events its root caused. */
  legs: readonly Target[];
}

export interface Matcher {
  /** The targets a root event is compared with: steps, and the transactions that reach an outcome. */
  readonly roots: readonly Target[];
  /** Template and interface names (Module:Entity) the specs name, to find candidate updates by the templates they touch. */
  readonly names: ReadonlySet<string>;
}

function damlRef(ref: string): { pkg: string; entity: string } {
  const body = ref.startsWith("#") ? ref.slice(1) : ref;
  const at = body.indexOf(":");
  return { pkg: body.slice(0, at), entity: body.slice(at + 1) };
}

function exerciseAction(exercise: WorkflowExercise, where: readonly WorkflowCondition[]): Action {
  const named = exercise.interface ?? exercise.template ?? "";
  return { kind: "exercise", ...damlRef(named), byInterface: exercise.interface !== undefined, choice: exercise.choice, where };
}

/** Whether a transaction can be matched to a step: one with an action, or an outcome a transaction reaches. */
export function matchableStep(step: WorkflowStep): boolean {
  if (step.outcome === undefined) return step.create !== undefined || step.exercise !== undefined;
  return (step.reachedBy ?? []).some((reach) => reach.exercise !== undefined);
}

/** The targets of every workflow, ready to compare events with. */
export function compileMatcher(workflows: readonly WorkflowDef[]): Matcher {
  const roots: Target[] = [];
  const names = new Set<string>();
  for (const workflow of workflows) {
    const previous = (id: string) => workflow.steps.filter((step) => step.next?.includes(id)).map((step) => step.id);
    const ref = (step: string, leg: string | null = null): StepRef => ({ app: workflow.app, workflow: workflow.id, step, leg });
    for (const step of workflow.steps) {
      if (step.outcome !== undefined) {
        // An outcome reached by a transaction of its own, such as withdrawing: a target like a step.
        for (const reach of step.reachedBy ?? []) {
          if (reach.exercise === undefined) continue;
          const action = exerciseAction(reach.exercise, []);
          names.add(action.entity);
          roots.push({ ref: ref(step.id), action, previous: previous(step.id), legs: [] });
        }
        continue;
      }
      const action: Action | null =
        step.create !== undefined
          ? { kind: "create", ...damlRef(step.create.template), byInterface: false, choice: null, where: step.where ?? [] }
          : step.exercise !== undefined
            ? exerciseAction(step.exercise, step.where ?? [])
            : null;
      if (action === null) continue;
      names.add(action.entity);
      const legs: Target[] = (step.inside ?? []).flatMap((leg) => {
        const legAction: Action | null =
          leg.create !== undefined
            ? { kind: "create", ...damlRef(leg.create.template), byInterface: false, choice: null, where: leg.where ?? [] }
            : leg.exercise !== undefined
              ? exerciseAction(leg.exercise, leg.where ?? [])
              : null;
        if (legAction === null) return [];
        names.add(legAction.entity);
        return [{ ref: ref(step.id, leg.id), action: legAction, previous: [], legs: [] }];
      });
      roots.push({ ref: ref(step.id), action, previous: previous(step.id), legs });
    }
  }
  return { roots, names };
}

/** What the matcher remembers between updates of one participant: who created each contract, and its fields. */
export interface MatchMemory {
  createdBy: Map<string, StepRef[]>;
  payloads: Map<string, unknown>;
}

export function emptyMemory(): MatchMemory {
  return { createdBy: new Map(), payloads: new Map() };
}

const sameStep = (a: StepRef, b: StepRef) => a.app === b.app && a.workflow === b.workflow && a.step === b.step && a.leg === b.leg;

/** `pkgId:Module:Entity` (or `#name:Module:Entity`) as its package name and `Module:Entity`. */
function eventRef(id: string, nameOf: PackageNameOf): { pkg: string | null; entity: string } {
  const at = id.indexOf(":");
  const head = id.slice(0, at);
  return { pkg: head.startsWith("#") ? head.slice(1) : nameOf(head), entity: id.slice(at + 1) };
}

function actionMatches(action: Action, event: LedgerEvent, nameOf: PackageNameOf): boolean {
  if (event.kind === "archived") return false;
  if (action.kind === "create") {
    if (event.kind !== "created") return false;
    const ref = eventRef(event.templateId, nameOf);
    return ref.pkg === action.pkg && ref.entity === action.entity;
  }
  if (event.kind !== "exercised" || event.choice !== action.choice) return false;
  const id = action.byInterface ? event.interfaceId : event.templateId;
  if (id === null) return false;
  const ref = eventRef(id, nameOf);
  return ref.pkg === action.pkg && ref.entity === action.entity;
}

/** A field through records, or undefined when the value has no such field. */
export function fieldAt(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const name of path.split(".")) {
    if (at === null || typeof at !== "object" || Array.isArray(at) || !Object.hasOwn(at, name)) return undefined;
    at = (at as Record<string, unknown>)[name];
  }
  return at;
}

/** Whether an event meets every condition: true, false, or null when a contract it reads was not seen. */
function conditionsHold(action: Action, event: LedgerEvent, memory: MatchMemory): boolean | null {
  let unknown = false;
  for (const condition of action.where) {
    const read = condition.in ?? (action.kind === "create" ? "contract" : "argument");
    let source: unknown;
    if (event.kind === "created") source = event.payload;
    else if (event.kind === "exercised" && read === "argument") source = event.argument;
    else if (event.kind === "exercised") {
      if (!memory.payloads.has(event.contractId)) {
        unknown = true;
        continue;
      }
      source = memory.payloads.get(event.contractId);
    }
    const value = fieldAt(source, condition.field);
    const allowed = Object.hasOwn(condition, "equals") ? [condition.equals] : (condition.oneOf ?? []);
    if (value === undefined || !allowed.some((item) => item === value)) return false;
  }
  return unknown ? null : true;
}

/** The targets an event fits, narrowed by conditions and then by lineage, and how. */
function place(targets: readonly Target[], event: LedgerEvent, nameOf: PackageNameOf, memory: MatchMemory): { targets: Target[]; how: MatchHow } {
  const fitting = targets.filter((target) => actionMatches(target.action, event, nameOf));
  if (fitting.length === 0) return { targets: [], how: "action" };
  let how: MatchHow = "action";
  let left = fitting.filter((target) => conditionsHold(target.action, event, memory) !== false);
  if (left.length < fitting.length) how = "condition";
  if (left.length > 1 && event.kind === "exercised") {
    const creators = memory.createdBy.get(event.contractId);
    if (creators !== undefined) {
      const after = left.filter((target) =>
        creators.some((creator) => creator.app === target.ref.app && creator.workflow === target.ref.workflow && target.previous.includes(creator.step)),
      );
      if (after.length > 0 && after.length < left.length) {
        left = after;
        how = "lineage";
      }
    }
  }
  return { targets: left, how };
}

/**
 * Matches one update, on one participant's view, and remembers what its matched events created. Call
 * it for every update of the participant, oldest first, with the same memory.
 */
export function matchUpdate(matcher: Matcher, update: LedgerUpdate, nameOf: PackageNameOf, memory: MatchMemory): UpdateMatch {
  const byId = new Map(update.events.map((event) => [event.eventId, event]));
  const parent = new Map<string, string>();
  for (const event of update.events) if (event.kind === "exercised") for (const child of event.children) parent.set(child, event.eventId);
  const rootOf = (eventId: string): string => {
    let at = eventId;
    for (let up = parent.get(at); up !== undefined; up = parent.get(at)) at = up;
    return at;
  };
  const descendants = (eventId: string): LedgerEvent[] => {
    const out: LedgerEvent[] = [];
    const walk = (id: string) => {
      const event = byId.get(id);
      if (event?.kind !== "exercised") return;
      for (const child of event.children) {
        const found = byId.get(child);
        if (found) {
          out.push(found);
          walk(child);
        }
      }
    };
    walk(eventId);
    return out;
  };

  const events: EventMatch[] = [];
  const stepsOfRoot = new Map<string, StepRef[]>();
  for (const event of update.events) {
    if (parent.has(event.eventId)) continue;
    const placed = place(matcher.roots, event, nameOf, memory);
    if (placed.targets.length === 0) continue;
    const refs = placed.targets.map((target) => target.ref);
    events.push({ eventId: event.eventId, refs, how: placed.how });
    stepsOfRoot.set(event.eventId, refs);
    // The legs of the step it is, when it is placed.
    if (placed.targets.length === 1) {
      const legs = placed.targets[0]?.legs ?? [];
      if (legs.length > 0)
        for (const inner of descendants(event.eventId)) {
          const leg = place(legs, inner, nameOf, memory);
          if (leg.targets.length > 0) events.push({ eventId: inner.eventId, refs: leg.targets.map((target) => target.ref), how: leg.how });
        }
    }
  }

  // Remember the contracts created here: their fields, and the steps of the root that created them.
  for (const event of update.events) {
    if (event.kind !== "created") continue;
    memory.payloads.set(event.contractId, event.payload);
    const steps = stepsOfRoot.get(rootOf(event.eventId));
    if (steps !== undefined)
      memory.createdBy.set(
        event.contractId,
        steps.filter((ref, i, all) => all.findIndex((other) => sameStep(other, ref)) === i),
      );
  }
  return { updateId: update.header.updateId, offset: update.header.offset, events };
}
