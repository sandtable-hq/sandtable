// The workflow steps of the network's updates (PLAN.md milestone W, phase W2), for the Live view's
// filter and the transaction tree. The specs come from the files the app specs list, read with
// packages/store on every request; packages/workflow-match places each update, one participant at a
// time, oldest first, from where the last request left off. A participant's updates are read from
// its node only when they touch a template a workflow names or one that implements an interface it
// names. A read that fails stops that participant's matching there, and the answer says so: the
// updates after it are not matched yet.

import { join } from "node:path";
import type { DamlPackage, LedgerUpdate, ServerContext, WorkflowDef } from "@sandtable/model";
import { readSpec, readWorkflows, SPEC_FILE } from "@sandtable/store";
import {
  advancePass,
  candidateFilter,
  compileMatcher,
  matchableStep,
  newPass,
  type Matcher,
  type MatchPass,
  type UpdateMatch,
} from "@sandtable/workflow-match";
import type { WorkflowCoverage, WorkflowLabel, WorkflowOption } from "../shared/index.ts";
import { describe, READER } from "./collector.ts";
import type { UnitIndex } from "./store.ts";

export interface WorkflowMatchingDeps {
  /** The decoded packages of the seed's DARs, or null when one cannot be read. */
  packages(ctx: ServerContext): Promise<DamlPackage[] | null>;
  /** One participant's whole view of an update. Defaults to the node, as Sandtable's reader user. */
  read?: (ctx: ServerContext, unit: string, updateId: string) => Promise<LedgerUpdate | null>;
  /** Package names by id, from the participant's package list. Defaults to the node. */
  packageNames?: (ctx: ServerContext, unit: string) => Promise<ReadonlyMap<string, string | null>>;
}

/** Where every unit asked for stands: the workflows, each unit's matches, and how far it got. */
export interface WorkflowMatches {
  workflows: WorkflowDef[];
  options: WorkflowOption[];
  problems: number;
  coverage: WorkflowCoverage[];
  /** The steps of an update on a unit, or null when that unit's matching has not reached it. */
  labelsOf(unit: string, updateId: string, offset: number): WorkflowLabel[] | null;
}

export interface WorkflowMatching {
  /** Brings the units' matching up to their newest indexed update. Null when the network lists no workflow spec. */
  advance(ctx: ServerContext, units: readonly UnitIndex[]): Promise<WorkflowMatches | null>;
}

interface Compiled {
  key: string;
  workflows: WorkflowDef[];
  matcher: Matcher;
  problems: number;
}

export function createWorkflowMatching(deps: WorkflowMatchingDeps): WorkflowMatching {
  const read = deps.read ?? ((ctx, unit, updateId) => ctx.nodes.ledger(unit, READER).updateById(updateId, { kind: "any-party" }));
  const packageNames =
    deps.packageNames ?? (async (ctx, unit) => new Map((await ctx.nodes.ledger(unit, READER).packages()).map((pkg) => [pkg.packageId, pkg.name] as const)));
  let compiled: Compiled | null = null;
  const passes = new Map<string, MatchPass>();
  // One advance at a time per unit, so two requests do not read the same updates twice.
  const running = new Map<string, Promise<void>>();

  async function load(ctx: ServerContext): Promise<Compiled | null> {
    const spec = await readSpec(join(ctx.paths.specDir, SPEC_FILE));
    if (!spec.ok || spec.workflows.length === 0) return null;
    const read = await readWorkflows(ctx.paths.specDir, spec);
    const key = JSON.stringify(read.workflows);
    if (compiled?.key !== key) {
      // The specs changed: every unit is matched again from its oldest indexed update.
      compiled = { key, workflows: read.workflows, matcher: compileMatcher(read.workflows), problems: read.ok ? 0 : read.problems.length };
      passes.clear();
    } else compiled.problems = read.ok ? 0 : read.problems.length;
    return compiled;
  }

  async function advanceUnit(ctx: ServerContext, ix: UnitIndex, current: Compiled, candidate: Parameters<typeof advancePass>[2]["candidate"]): Promise<void> {
    const key = `${ix.unit}/${ix.instanceId}`;
    const pass = passes.get(key) ?? newPass();
    passes.set(key, pass);
    let names: ReadonlyMap<string, string | null>;
    try {
      names = await packageNames(ctx, ix.unit);
    } catch (error) {
      pass.stopped = { offset: (pass.through ?? 0) + 1, reason: `its packages could not be listed, to name the packages of its events: ${describe(error)}` };
      return;
    }
    const headers = ix.headersWhere(() => true, { after: pass.through });
    await advancePass(pass, headers, {
      matcher: current.matcher,
      nameOf: (id) => names.get(id) ?? null,
      read: (updateId) => read(ctx, ix.unit, updateId),
      candidate,
    });
  }

  async function advance(ctx: ServerContext, units: readonly UnitIndex[]): Promise<WorkflowMatches | null> {
    const current = await load(ctx);
    if (current === null) return null;
    const candidate = candidateFilter(current.matcher, await deps.packages(ctx));
    await Promise.all(
      units.map(async (ix) => {
        const key = `${ix.unit}/${ix.instanceId}`;
        const before = running.get(key) ?? Promise.resolve();
        const next = before.then(() => advanceUnit(ctx, ix, current, candidate));
        running.set(
          key,
          next.catch(() => undefined),
        );
        await next;
      }),
    );
    const titles = titlesOf(current.workflows);
    const passOf = new Map(units.map((ix) => [ix.unit, passes.get(`${ix.unit}/${ix.instanceId}`)] as const));
    return {
      workflows: current.workflows,
      options: current.workflows.map((workflow) => ({
        app: workflow.app,
        workflow: workflow.id,
        title: workflow.title,
        // The steps a transaction can be matched to: an outcome reached only by a deadline has none.
        steps: workflow.steps.filter(matchableStep).map((step) => ({ id: step.id, title: step.title })),
      })),
      problems: current.problems,
      coverage: units.map((ix) => {
        const pass = passOf.get(ix.unit);
        return { unit: ix.unit, through: pass?.through ?? null, stopped: pass?.stopped ?? null };
      }),
      labelsOf: (unit, updateId, offset) => {
        const pass = passOf.get(unit);
        if (pass === undefined || pass.through === null || pass.through < offset) return null;
        const match = pass.matches.get(updateId);
        return match === undefined ? [] : labelsOf(match, titles);
      },
    };
  }

  return { advance };
}

type Titles = Map<string, { title: string; steps: Map<string, string>; legs: Map<string, string> }>;

function titlesOf(workflows: readonly WorkflowDef[]): Titles {
  return new Map(
    workflows.map((workflow) => [
      `${workflow.app}/${workflow.id}`,
      {
        title: workflow.title,
        steps: new Map(workflow.steps.map((step) => [step.id, step.title])),
        legs: new Map(workflow.steps.flatMap((step) => (step.inside ?? []).map((leg) => [leg.id, leg.title] as const))),
      },
    ]),
  );
}

/** An update's matches as labels, one per step or leg, each once. */
export function labelsOf(match: UpdateMatch, titles: Titles): WorkflowLabel[] {
  const labels: WorkflowLabel[] = [];
  for (const event of match.events)
    for (const ref of event.refs) {
      if (labels.some((label) => label.app === ref.app && label.workflow === ref.workflow && label.step === ref.step && label.leg === ref.leg)) continue;
      const names = titles.get(`${ref.app}/${ref.workflow}`);
      labels.push({
        app: ref.app,
        workflow: ref.workflow,
        title: names?.title ?? ref.workflow,
        step: ref.step,
        stepTitle: names?.steps.get(ref.step) ?? ref.step,
        leg: ref.leg,
        legTitle: ref.leg === null ? null : (names?.legs.get(ref.leg) ?? ref.leg),
        how: event.how,
        unplaced: event.refs.length > 1,
      });
    }
  return labels;
}
