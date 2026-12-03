// Route handlers. Update lists come from the index, and history older than the index holds from
// the node. Update bodies, a party's view, active contracts, contracts' lifecycles, and parties are
// always read from the node: the index is for navigation, the node is for truth (PLAN.md section
// 8.2). A party in a request may be an alias from the spec's seed (aliases.ts).

import {
  ADMIN_USER,
  appFilterFor,
  appFilterOf,
  handler,
  NodeError,
  type ActiveContract,
  type NetworkSnapshot,
  type Party,
  type RegisteredRoute,
  type ServerContext,
  type UnitSnapshot,
  type UpdateFilter,
  type UpdateHeader,
} from "@sandtable/model";
import {
  ActiveContractsRequestSchema,
  appsOfUpdate,
  MAX_LIVE,
  ContractRequestSchema,
  DEFAULT_CONTRACT_PAGE,
  DEFAULT_LIVE,
  DEFAULT_UPDATE_PAGE,
  isNetworkAutomation,
  ledgerRoutes,
  LiveRequestSchema,
  needsPackageNames,
  networkPartiesOf,
  parseTemplateRef,
  resolveTemplateRef,
  templateMatches,
  UpdateLookupRequestSchema,
  UpdatePageRequestSchema,
  withoutAutomation,
  LineageRequestSchema,
  type LiveSnapshot,
  type ResolvedTemplateRef,
  type UnitUpdateResult,
  type UpdatePage,
  type WorkflowLabel,
} from "../shared/index.ts";
import { resolveParty } from "./aliases.ts";
import { describe, headerOf, presenceOf, READER, readerLedger, type UnitPresence } from "./collector.ts";
import { createTemplateTypes, type TemplateTypesReader } from "./dar-types.ts";
import { nodeFailure, RouteError } from "./errors.ts";
import { filterFor, locate, requireNode } from "./locate.ts";
import type { LedgerIndex } from "./store.ts";
import { isParticipantUnit, listStatuses, notCollected } from "./supervisor.ts";
import { ContractTracer } from "./trace.ts";
import { createWorkflowMatching, type WorkflowMatches, type WorkflowMatching } from "./workflows.ts";

export interface RouteDeps {
  index: LedgerIndex;
  // The snapshot the collectors last saw, used when the network cannot be read right now.
  lastSnapshot(): NetworkSnapshot | null;
  types?: TemplateTypesReader;
  tracer?: ContractTracer;
  workflows?: WorkflowMatching;
}

// One unit's steps of an update: null when its matching has not reached the update. `submitter` is
// the participant that submitted it, the one that reports the traffic paid (spike F19).
export interface UnitSteps {
  labels: readonly WorkflowLabel[] | null;
  submitter: boolean;
}

// The steps of an update across the units that hold it. Each participant matches only the part of
// the transaction it sees, and a part can look like another workflow's first step, such as a swap's
// allocation on the registry's node. So the submitting participant, which sees the whole of it, is
// believed whenever its matching has reached the update, even when it matched nothing. Without it, a
// unit that placed the update as one step is believed over one that left it unplaced, which may not
// have seen the contract it exercises created.
export function mergeLabels(views: readonly UnitSteps[]): WorkflowLabel[] {
  const known = views.flatMap((view) => (view.labels === null ? [] : [{ labels: view.labels, submitter: view.submitter }]));
  const submitted = known.filter((view) => view.submitter).map((view) => view.labels);
  const lists = known.map((view) => view.labels);
  const placed = lists.filter((list) => list.some((label) => label.leg === null && !label.unplaced));
  const merged: WorkflowLabel[] = [];
  for (const list of submitted.length > 0 ? submitted : placed.length > 0 ? placed : lists)
    for (const label of list)
      if (!merged.some((item) => item.app === label.app && item.workflow === label.workflow && item.step === label.step && item.leg === label.leg))
        merged.push(label);
  return merged;
}

// With a template filter, at most this many of the node's pages are read to fill one page.
const MAX_FILTERED_PAGES = 20;

export function createRoutes(deps: RouteDeps): RegisteredRoute[] {
  const { index } = deps;
  const types = deps.types ?? createTemplateTypes();
  const tracer = deps.tracer ?? new ContractTracer(index);
  const workflows = deps.workflows ?? createWorkflowMatching({ packages: (ctx) => types.packages(ctx) });

  // The network's parties besides the DSO, which network automation is judged by (automation.ts):
  // the units' operator parties, from the snapshot the collectors last saw when the network cannot
  // be read. Without either, only the DSO party is known, so less is hidden.
  const networkParties = async (ctx: ServerContext): Promise<Set<string>> => {
    const snapshot = await ctx.network.snapshot().catch(() => deps.lastSnapshot());
    return new Set(networkPartiesOf(snapshot?.units ?? []));
  };

  const collectors = handler(ledgerRoutes.collectors, undefined, async ({ query }, ctx) => {
    // `app` (PLAN.md v6, phase A8): the collectors of those apps' validators.
    const filter = await appFilterFor(ctx.network, query["app"]);
    const snapshot = await ctx.network.snapshot().catch(() => deps.lastSnapshot());
    const statuses = listStatuses(index, snapshot);
    return filter === null ? statuses : statuses.filter((status) => filter.showsUnit(status.unit));
  });

  const updates = handler(ledgerRoutes.updates, UpdatePageRequestSchema, async ({ params, body }, ctx): Promise<UpdatePage> => {
    const located = await locate(ctx, index, params.unit);
    const limit = body.limit ?? DEFAULT_UPDATE_PAGE;
    const party = await resolveParty(ctx, located.id, body.party);
    const before = body.before ?? null;
    const after = body.after ?? null;
    const ix = located.index;
    const parties = body.hideAutomation === true ? await networkParties(ctx) : null;
    const hide = parties === null ? undefined : (header: UpdateHeader) => isNetworkAutomation(header, parties);
    const none = hide === undefined ? null : 0;
    const page = {
      unit: located.id,
      instanceId: ix?.instanceId ?? located.unit?.instanceId ?? null,
      departed: located.departed,
      party,
      before,
      after,
      collector: ix ? ix.status() : notCollected(located.unit as UnitSnapshot),
    };
    const nothingBetween = before !== null && after !== null && before - 1 <= after;
    if (nothingBetween) return { ...page, headers: [], source: "index", nextBefore: null, prunedUpTo: ix?.prunedGap?.toOffset ?? null, hiddenAutomation: none };

    // From the index, while the page lies inside the range it covers.
    if (ix && ix.coveredAfter !== null && (before === null || before - 1 > ix.coveredAfter)) {
      const found = ix.page({ before, after, limit, party, ...(hide === undefined ? {} : { hide }) });
      const last = found.headers[found.headers.length - 1];
      const prunedUpTo = ix.prunedGap?.toOffset ?? null;
      let nextBefore: number | null = null;
      if (found.more && last) nextBefore = last.offset;
      // Older history is on the node, unless coverage starts right after what the node pruned, or
      // the page stops above it.
      else if (ix.coveredAfter > 0 && !located.departed && ix.coveredAfter !== prunedUpTo && (after === null || after < ix.coveredAfter))
        nextBefore = ix.coveredAfter + 1;
      return { ...page, headers: found.headers, source: "index", nextBefore, prunedUpTo, hiddenAutomation: hide === undefined ? null : found.hidden };
    }
    // A removed unit's node cannot be asked for older history.
    if (located.departed) return { ...page, headers: [], source: "index", nextBefore: null, prunedUpTo: null, hiddenAutomation: none };

    // From the node: the `limit` offsets below `before`. Offsets increase strictly, so that window
    // holds at most `limit` updates, and one page returns all of them.
    requireNode(located, "updates");
    // The window never reaches below the node's pruning offset, which would fail, or below `after`.
    try {
      const api = readerLedger(ctx.nodes, located.id);
      const pruned = await api.latestPrunedOffset();
      const upper = before ?? (await api.ledgerEnd([])).offset + 1;
      const floor = Math.max(pruned, after ?? 0);
      const lowest = Math.max(floor, upper - 1 - limit);
      const prunedUpTo = pruned > 0 ? pruned : null;
      if (upper - 1 <= floor) return { ...page, headers: [], source: "node", nextBefore: null, prunedUpTo, hiddenAutomation: none };
      const read = await api.updatesPage({ afterOffset: lowest, maxPageSize: limit, filter: filterFor(party) });
      const all = read.updates
        .filter((update) => update.header.offset < upper)
        .map((update) => headerOf(located.id, update))
        .sort((a, b) => b.offset - a.offset);
      const headers = hide === undefined ? all : all.filter((header) => !hide(header));
      const hiddenAutomation = hide === undefined ? null : all.length - headers.length;
      return { ...page, headers, source: "node", nextBefore: lowest > floor ? lowest + 1 : null, prunedUpTo, hiddenAutomation };
    } catch (error) {
      throw nodeFailure(error, located.id, "reading updates");
    }
  });

  const lookup = handler(ledgerRoutes.lookup, UpdateLookupRequestSchema, async ({ params, body }, ctx) => {
    const party = await resolveParty(ctx, body.unit ?? null, body.party);
    const filter = filterFor(party);
    const snapshot = await ctx.network.snapshot().catch(() => null);
    let targets: { id: string; presence: UnitPresence }[];
    if (body.unit !== undefined) {
      const unit = snapshot?.units.find((u) => u.id === body.unit) ?? null;
      if (snapshot && !unit) {
        if (index.find(body.unit))
          return { updateId: params.updateId, party, results: [{ unit: body.unit, outcome: "unknown" as const, reason: "The unit was removed." }] };
        throw new RouteError("not-found", `There is no unit named ${body.unit}.`, { unit: body.unit });
      }
      if (unit && !isParticipantUnit(unit))
        throw new RouteError("invalid-request", `${unit.id} is a ${unit.kind} unit, which has no participant.`, { unit: unit.id });
      // Without a snapshot, ask the node anyway: it may well answer.
      targets = [{ id: body.unit, presence: unit ? presenceOf(unit) : { kind: "active" } }];
    } else {
      if (!snapshot) throw new RouteError("internal", "The network status could not be read, so Sandtable does not know which units to ask. Name a unit.");
      targets = snapshot.units.filter(isParticipantUnit).map((unit) => ({ id: unit.id, presence: presenceOf(unit) }));
    }
    const results = await Promise.all(targets.map((target) => lookupOn(ctx, target, params.updateId, filter)));
    // The workflow steps it was matched to, on each unit that holds it.
    const found = results.flatMap((result) => (result.outcome === "found" ? [result] : []));
    let flows: WorkflowMatches | null = null;
    if (found.length > 0)
      flows = await workflows.advance(
        ctx,
        index.currentUnits().filter((ix) => found.some((result) => result.unit === ix.unit)),
      );
    if (flows === null) return { updateId: params.updateId, party, results };
    const labels: Record<string, WorkflowLabel[]> = {};
    const unknown: Record<string, string> = {};
    for (const result of found) {
      const steps = flows.labelsOf(result.unit, params.updateId, result.update.header.offset);
      if (steps !== null) labels[result.unit] = steps;
      else {
        const stopped = flows.coverage.find((item) => item.unit === result.unit)?.stopped;
        unknown[result.unit] =
          stopped !== null && stopped !== undefined
            ? `Matching stopped at offset ${stopped.offset} on ${result.unit}: ${stopped.reason}`
            : `Sandtable's index on ${result.unit} has not reached this update yet`;
      }
    }
    return { updateId: params.updateId, party, results, workflows: { labels, unknown } };
  });

  const activeContracts = handler(ledgerRoutes.activeContracts, ActiveContractsRequestSchema, async ({ params, body }, ctx) => {
    if (body.pageToken !== undefined && body.offset === undefined) {
      throw new RouteError("invalid-request", "A page token is only valid at the offset of the page it came from. Give that offset too.");
    }
    const ref = body.template === undefined ? null : parseTemplateRef(body.template);
    if (body.template !== undefined && ref === null)
      throw new RouteError(
        "invalid-request",
        `"${body.template}" is not a template. Write Module:Template, #package-name:Module:Template, or a full template id.`,
        {
          template: body.template,
        },
      );
    const located = await locate(ctx, index, params.unit);
    requireNode(located, "active contracts");
    const party = await resolveParty(ctx, located.id, body.party);
    const pageSize = body.pageSize ?? DEFAULT_CONTRACT_PAGE;
    try {
      const api = ctx.nodes.ledger(located.id, READER);
      const resolved = ref === null ? null : resolveTemplateRef(ref, needsPackageNames(ref) ? await api.packages() : null);
      const atOffset = body.offset ?? (await api.ledgerEnd([])).offset;
      const contracts: ActiveContract[] = [];
      let token = body.pageToken ?? null;
      let read = 0;
      // Without a filter, one of the node's pages. With one, the node's pages are filtered here until
      // the page is full or the node has no more.
      for (let pages = 0; pages < (resolved === null ? 1 : MAX_FILTERED_PAGES); pages += 1) {
        const answer = await api.activeContracts({ atOffset, filter: filterFor(party), pageSize, pageToken: token });
        read += answer.contracts.length;
        contracts.push(...(resolved === null ? answer.contracts : answer.contracts.filter((c) => templateMatches(resolved, c.templateId))));
        token = answer.nextPageToken;
        if (token === null || contracts.length >= pageSize) break;
      }
      return { unit: located.id, atOffset, party, template: body.template ?? null, contracts, read, nextPageToken: token };
    } catch (error) {
      throw nodeFailure(error, located.id, "reading active contracts");
    }
  });

  const parties = handler(ledgerRoutes.parties, undefined, async ({ params }, ctx) => {
    const located = await locate(ctx, index, params.unit);
    requireNode(located, "parties");
    let known: { party: string; local: boolean }[];
    try {
      // Listing parties is a party-management call, which needs the participant admin right: the
      // reader user can read every party's updates but not list parties (Canton's authorization docs).
      known = await ctx.nodes.ledger(located.id, { userId: ADMIN_USER }).parties();
    } catch (error) {
      throw nodeFailure(error, located.id, "reading parties");
    }
    // Aliases are a convenience. Without them the parties are still listed, by id.
    const aliases = new Map<string, { unit: string; alias: string }>();
    try {
      const env = await ctx.network.env();
      for (const unit of env.units) for (const [alias, id] of Object.entries(unit.parties)) aliases.set(id, { unit: unit.id, alias });
    } catch {
      aliases.clear();
    }
    const list: Party[] = known.map(({ party, local }) => {
      const named = aliases.get(party);
      return { id: party, unit: named?.unit ?? (local ? located.id : null), alias: named?.alias ?? null, local, inSpec: named !== undefined };
    });
    // Local parties first, then those with an alias, each by name.
    return list.sort(
      (a, b) =>
        Number(b.local) - Number(a.local) ||
        Number(a.alias === null) - Number(b.alias === null) ||
        (a.alias ?? "").localeCompare(b.alias ?? "") ||
        a.id.localeCompare(b.id),
    );
  });

  const templateTypes = handler(ledgerRoutes.templateTypes, undefined, async ({ params }, ctx) => types.types(ctx, params.templateId));

  const contract = handler(ledgerRoutes.contract, ContractRequestSchema, async ({ params, body, signal }, ctx) => {
    const located = await locate(ctx, index, params.unit);
    const party = await resolveParty(ctx, located.id, body.party);
    return tracer.lifecycle(ctx, located, params.contractId, { party, template: body.template ?? null }, signal);
  });

  const lineage = handler(ledgerRoutes.lineage, LineageRequestSchema, async ({ params, body, signal }, ctx) => {
    const located = await locate(ctx, index, params.unit);
    const party = await resolveParty(ctx, located.id, body.party);
    return tracer.lineage(ctx, located, params.updateId, party, signal);
  });

  const live = handler(ledgerRoutes.live, LiveRequestSchema, async ({ body }, ctx) => {
    const snapshot = await ctx.network.snapshot().catch(() => deps.lastSnapshot());
    const statuses = listStatuses(index, snapshot);
    const unit = body.unit ?? null;
    if (unit !== null && !statuses.some((status) => status.unit === unit))
      throw new RouteError("not-found", `There is no participant unit named ${unit}.`, { unit });
    const party = await resolveParty(ctx, unit, body.party);
    const ref = body.template === undefined ? null : parseTemplateRef(body.template);
    if (body.template !== undefined && ref === null)
      throw new RouteError(
        "invalid-request",
        `"${body.template}" is not a template. Write Module:Template, #package-name:Module:Template, or a full template id.`,
        {
          template: body.template,
        },
      );
    let template: ResolvedTemplateRef | null = null;
    if (ref !== null) template = resolveTemplateRef(ref, needsPackageNames(ref) ? await packageNames(ctx, snapshot, unit) : null);
    const limit = body.limit ?? DEFAULT_LIVE;
    // The apps each update belongs to (model apps.ts). With `app`, the newest updates of those apps:
    // more are read from each unit, since an update's apps are known only across the units that hold it.
    const asked = await appFilterFor(ctx.network, body.app);
    const apps = asked ?? (snapshot !== null && snapshot.apps.length > 0 ? appFilterOf(snapshot.apps, await ctx.network.env().catch(() => null), []) : null);
    const parties = body.hideAutomation === true ? await networkParties(ctx) : null;
    // Workflow steps (milestone W, phase W2): every unit's matching brought up to date, so each
    // update's steps are known on every unit that holds it.
    const flows = await workflows.advance(ctx, index.currentUnits());
    let wanted: { app: string; workflow: string; step: string | null } | null = null;
    if (body.workflow !== undefined) {
      const [app = "", id = ""] = body.workflow.split("/");
      const option = flows?.options.find((item) => item.app === app && item.workflow === id);
      if (option === undefined)
        throw new RouteError(
          "not-found",
          `No app lists a sound workflow spec ${body.workflow}.${flows === null || flows.options.length === 0 ? "" : ` The workflows are ${flows.options.map((item) => `${item.app}/${item.workflow}`).join(", ")}.`}`,
        );
      if (body.step !== undefined && !option.steps.some((step) => step.id === body.step))
        throw new RouteError(
          "not-found",
          `${body.workflow} has no step ${body.step} that a transaction is matched to. Those it has are ${option.steps.map((step) => step.id).join(", ")}.`,
        );
      wanted = { app, workflow: id, step: body.step ?? null };
    }
    // Each update's steps across every unit that holds it (mergeLabels), once per update.
    const stepsByUpdate = new Map<string, WorkflowLabel[]>();
    const stepsOf = (updateId: string): WorkflowLabel[] => {
      let steps = stepsByUpdate.get(updateId);
      if (steps === undefined) {
        steps =
          flows === null
            ? []
            : mergeLabels(
                index.currentUnits().flatMap((ix) => {
                  const held = ix.findUpdate(updateId);
                  return held === null ? [] : [{ labels: flows.labelsOf(held.unit, held.updateId, held.offset), submitter: held.paidTrafficCost !== null }];
                }),
              );
        stepsByUpdate.set(updateId, steps);
      }
      return steps;
    };
    const ofWorkflow = (header: UpdateHeader): boolean =>
      wanted === null ||
      stepsOf(header.updateId).some(
        (label) => label.app === wanted.app && label.workflow === wanted.workflow && label.leg === null && (wanted.step === null || label.step === wanted.step),
      );
    const matches = (header: UpdateHeader): boolean =>
      (party === null || header.witnesses.includes(party)) &&
      (template === null || header.templates.some((id) => templateMatches(template, id))) &&
      ofWorkflow(header);
    // Without automation: each unit's newest headers that are not automation there, with the
    // automation headers newer than the last of them, so an update that is automation on one unit
    // and not on another is listed with every unit that holds it.
    const read = index
      .currentUnits()
      .filter((ix) => unit === null || ix.unit === unit)
      .flatMap((ix) => {
        const skipped: UpdateHeader[] = [];
        const found = ix.newest(
          (header) => {
            if (!matches(header)) return false;
            if (parties === null || !isNetworkAutomation(header, parties)) return true;
            skipped.push(header);
            return false;
          },
          asked === null ? limit : MAX_LIVE,
        );
        return [...found, ...skipped];
      })
      .sort((a, b) => b.recordTime.localeCompare(a.recordTime) || a.unit.localeCompare(b.unit));
    const judged = parties === null ? { headers: read, hidden: [] } : withoutAutomation(read, parties);
    const candidates = judged.headers;
    const appsOf: Record<string, string[]> = {};
    if (apps !== null) {
      const seen = new Map<string, { units: string[]; parties: string[]; kind: UpdateHeader["kind"] }>();
      for (const header of candidates) {
        const entry = seen.get(header.updateId) ?? { units: [], parties: [], kind: header.kind };
        entry.units.push(header.unit);
        entry.parties.push(...header.witnesses);
        seen.set(header.updateId, entry);
      }
      for (const [updateId, entry] of seen) {
        const ids = appsOfUpdate(apps, entry);
        if (ids.length > 0) appsOf[updateId] = ids;
      }
    }
    const headers = (asked === null ? candidates : candidates.filter((header) => asked.showsApps(appsOf[header.updateId] ?? []))).slice(0, limit);
    const listed = new Set(headers.map((header) => header.updateId));
    const shownApps = Object.fromEntries(Object.entries(appsOf).filter(([updateId]) => listed.has(updateId)));
    const labels: Record<string, WorkflowLabel[]> = {};
    if (flows !== null)
      for (const updateId of listed) {
        const steps = stepsOf(updateId);
        if (steps.length > 0) labels[updateId] = steps;
      }
    return {
      headers,
      filter: { unit, party, template, workflow: wanted },
      collectors: statuses,
      apps: shownApps,
      automation: automationOf(parties, judged.hidden, read, headers, limit),
      workflows: flows === null ? null : { options: flows.options, labels, coverage: flows.coverage, problems: flows.problems },
    };
  });

  return [collectors, updates, lookup, activeContracts, parties, templateTypes, contract, lineage, live];
}

// What the live view hid: the update ids left out that are newer than the oldest header listed, or
// all of them when the list is not full.
function automationOf(
  parties: ReadonlySet<string> | null,
  hidden: readonly string[],
  read: readonly UpdateHeader[],
  listed: readonly UpdateHeader[],
  limit: number,
): LiveSnapshot["automation"] {
  if (parties === null) return null;
  const oldest = listed.length >= limit ? (listed[listed.length - 1]?.recordTime ?? null) : null;
  const ids = new Set(hidden);
  const newer = new Set(read.filter((header) => ids.has(header.updateId) && (oldest === null || header.recordTime >= oldest)).map((header) => header.updateId));
  return { networkParties: [...parties], hidden: newer.size };
}

// The packages the units list, to resolve a template named by package name. A unit that cannot be
// read makes the filter fail: matching against some units' packages could hide updates.
async function packageNames(ctx: ServerContext, snapshot: NetworkSnapshot | null, unit: string | null): Promise<{ packageId: string; name: string | null }[]> {
  const units = (snapshot?.units ?? []).filter((u) => isParticipantUnit(u) && presenceOf(u).kind === "active" && (unit === null || u.id === unit));
  const lists = await Promise.all(
    units.map(async (u) => {
      try {
        return await ctx.nodes.ledger(u.id, READER).packages();
      } catch (error) {
        throw nodeFailure(error, u.id, "listing packages to resolve the template's package name");
      }
    }),
  );
  return lists.flat();
}

async function lookupOn(ctx: ServerContext, target: { id: string; presence: UnitPresence }, updateId: string, filter: UpdateFilter): Promise<UnitUpdateResult> {
  if (target.presence.kind !== "active") return { unit: target.id, outcome: "unknown", reason: target.presence.reason };
  try {
    const update = await ctx.nodes.ledger(target.id, READER).updateById(updateId, filter);
    if (update === null) return { unit: target.id, outcome: "not-found" };
    return { unit: target.id, outcome: "found", update: { ...update, header: headerOf(target.id, update) } };
  } catch (error) {
    if (error instanceof NodeError && error.code === "UPDATE_NOT_FOUND") return { unit: target.id, outcome: "not-found" };
    const prefix = error instanceof NodeError && error.reason === "unauthorized" ? "The node refused Sandtable's reader user. " : "";
    return { unit: target.id, outcome: "unknown", reason: `${prefix}${describe(error)}` };
  }
}
