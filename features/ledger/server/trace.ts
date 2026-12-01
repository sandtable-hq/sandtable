// A contract's lifecycle, and the workflow around a transaction, read from the nodes (phase A3).
//
// The Ledger API this feature uses has no read by contract id, so a contract's events are found by
// reading updates: Sandtable's index says which of a unit's updates touch the contract's template
// (an update's header lists every template its events name), and those updates are read from the
// node, as the reader user or with one party's filter. The index only points; every event shown
// comes from the node (PLAN.md section 8.2). What the search covered is reported with it, so an
// answer it could not give is unknown, never absent:
//
// - Updates older than the index holds, or newer than its collector has read, are not searched.
//   That matters only on the side of the contract not yet accounted for: nothing happens to a
//   contract before it is created, or after it is archived.
// - At most `maxReads` updates are read per search. The rest are counted.
// - A read that fails is a gap with its reason.
//
// Whether a contract is active is read from the node's active contracts. A unit that hosts none of
// its stakeholders saw it created as a witness only, and does not see what happens to it next: its
// view ends there, and the workflow asks the other units.

import type { ActiveContract, LedgerApi, LedgerCallOptions, LedgerEvent, ServerContext, UpdateFilter, UpdateHeader } from "@sandtable/model";
import {
  parseTemplateRef,
  splitTemplateId,
  type ContractEvent,
  type ContractLifecycle,
  type ContractState,
  type SearchCoverage,
  type Workflow,
  type WorkflowContract,
  type WorkflowStep,
} from "../shared/index.ts";
import { describe, headerOf, presenceOf, READER } from "./collector.ts";
import { RouteError, nodeFailure } from "./errors.ts";
import { filterFor, requireNode, type Located } from "./locate.ts";
import type { LedgerIndex, UnitIndex } from "./store.ts";
import { isParticipantUnit } from "./supervisor.ts";

export interface TraceOptions {
  // Updates read from a node per search, at most.
  maxReads: number;
  // Reads of one search at once.
  concurrency: number;
  // Pages of active contracts read to find or confirm a contract, and their size.
  acsPages: number;
  acsPageSize: number;
  // How long one node call may take.
  callTimeoutMs: number;
}

export const DEFAULT_TRACE_OPTIONS: TraceOptions = { maxReads: 200, concurrency: 8, acsPages: 10, acsPageSize: 500, callTimeoutMs: 10_000 };

interface Search {
  events: ContractEvent[];
  coverage: SearchCoverage;
}

interface SearchQuery {
  contractId: string;
  // A template id or "Module:Template": only updates that touch a template of that name are read.
  // Null: every update the index holds in the range.
  template: string | null;
  filter: UpdateFilter;
  // Only offsets above `after` and below `before`.
  after?: number | null;
  before?: number | null;
  // Which side of the contract is being looked for, to say which gaps matter: "creation" ignores
  // updates newer than the index, "uses" ignores updates older than it.
  looking: "creation" | "uses" | "all";
}

export class ContractTracer {
  private readonly index: LedgerIndex;
  private readonly options: TraceOptions;

  constructor(index: LedgerIndex, options: Partial<TraceOptions> = {}) {
    this.index = index;
    this.options = { ...DEFAULT_TRACE_OPTIONS, ...options };
  }

  // One contract's lifecycle on a unit.
  async lifecycle(
    ctx: ServerContext,
    located: Located,
    contractId: string,
    request: { party: string | null; template: string | null },
    signal?: AbortSignal,
  ): Promise<ContractLifecycle> {
    requireNode(located, "the contract");
    const api = ctx.nodes.ledger(located.id, READER);
    const call = this.callOptions(signal);
    const filter = filterFor(request.party);
    let template = request.template;
    let active: { contract: ActiveContract; atOffset: number } | null = null;
    const notes: string[] = [];

    // Without a template, the active contracts say which template it is, if it is active.
    if (template === null) {
      const found = await this.findActive(api, located.id, contractId, filter, call);
      if (found.contract !== null) {
        active = { contract: found.contract, atOffset: found.atOffset };
        template = found.contract.templateId;
      } else if (!found.complete) {
        notes.push(`It is not among the first ${found.read} active contracts at offset ${found.atOffset}, and no template was given to narrow the search.`);
      }
    }

    const search = await this.search(ctx, located, { contractId, template, filter, looking: "all" }, signal);
    search.coverage.gaps.unshift(...notes);
    if (notes.length > 0) search.coverage.complete = false;
    const events = search.events.filter((entry) => entry.unit === located.id);
    const created = events.find((entry) => entry.event.kind === "created") ?? null;
    const uses = events.filter((entry) => entry.event.kind !== "created");
    const archived = uses.find((entry) => consumes(entry.event)) ?? null;
    const templateId =
      created?.event.templateId ??
      uses[0]?.event.templateId ??
      active?.contract.templateId ??
      (template !== null && splitTemplateId(template) ? template : null);

    let state: ContractState;
    if (archived !== null) state = { kind: "archived" };
    else if (created !== null && created.event.kind === "created") {
      const stakeholders = new Set([...created.event.signatories, ...created.event.observers]);
      const hosted = created.event.witnesses.filter((party) => stakeholders.has(party));
      if (hosted.length === 0) state = { kind: "not-a-stakeholder", witnesses: [...created.event.witnesses] };
      else if (active !== null) state = { kind: "active", atOffset: active.atOffset };
      else {
        const found = await this.findActive(api, located.id, contractId, { kind: "parties", parties: hosted }, call);
        if (found.contract !== null) state = { kind: "active", atOffset: found.atOffset };
        else if (found.failed !== null) state = { kind: "unknown", reason: found.failed };
        else if (found.complete)
          state = {
            kind: "unknown",
            reason: `The node's active contracts at offset ${found.atOffset} do not hold it, and no archive was found in what was searched. It may have been archived after what the index has read.`,
          };
        else
          state = {
            kind: "unknown",
            reason: `Not among the first ${found.read} active contracts of its stakeholders at offset ${found.atOffset}, and no archive was found.`,
          };
      }
    } else if (active !== null) state = { kind: "active", atOffset: active.atOffset };
    else if (events.length === 0 && search.coverage.complete && search.coverage.range !== null)
      state = { kind: "not-here", upTo: search.coverage.range.to, template };
    else state = { kind: "unknown", reason: "No event on this contract was found in what was searched." };

    return {
      unit: located.id,
      contractId,
      party: request.party,
      templateId,
      created,
      uses,
      archived,
      state,
      coverage: search.coverage,
    };
  }

  // The workflow around a transaction on a unit.
  async workflow(ctx: ServerContext, located: Located, updateId: string, party: string | null, signal?: AbortSignal): Promise<Workflow> {
    requireNode(located, "the workflow");
    const call = this.callOptions(signal);
    const filter = filterFor(party);
    let update;
    try {
      update = await ctx.nodes.ledger(located.id, READER).updateById(updateId, filter, call);
    } catch (error) {
      throw nodeFailure(error, located.id, "reading the update");
    }
    if (update === null)
      throw new RouteError("not-found", `${located.id}'s node holds no update with id ${updateId}${party === null ? "" : ` for ${party}`}.`, {
        unit: located.id,
        updateId,
      });
    const header = headerOf(located.id, update);
    const createdHere = new Set(update.events.filter((event) => event.kind === "created").map((event) => event.contractId));

    const wanted = new Map<string, { templateId: string; role: "input" | "output" }>();
    for (const event of update.events) {
      if (event.kind === "created") wanted.set(event.contractId, { templateId: event.templateId, role: "output" });
      else if (!createdHere.has(event.contractId) && !wanted.has(event.contractId))
        wanted.set(event.contractId, { templateId: event.templateId, role: "input" });
    }

    const others = (located.snapshot?.units ?? []).filter((unit) => isParticipantUnit(unit) && unit.id !== located.id && presenceOf(unit).kind === "active");
    const contracts: WorkflowContract[] = [];
    for (const [contractId, { templateId, role }] of wanted) {
      const query: SearchQuery =
        role === "input"
          ? { contractId, template: templateId, filter, before: header.offset, looking: "creation" }
          : { contractId, template: templateId, filter, after: header.offset, looking: "uses" };
      const here = await this.search(ctx, located, query, signal);
      const events = here.events.filter((entry) => (role === "input" ? entry.event.kind === "created" : entry.event.kind !== "created"));
      const ends: string[] = [...here.coverage.gaps];
      let lookElsewhere = false;
      if (role === "input" && events.length === 0) {
        ends.push(
          here.coverage.complete
            ? `${located.id} holds no transaction that created it${party === null ? "" : ` for ${party}`}: its parties met the contract in this transaction.`
            : `Its creation was not found on ${located.id} in what was searched.`,
        );
        lookElsewhere = true;
      }
      if (role === "output") {
        const created = update.events.find((event) => event.kind === "created" && event.contractId === contractId);
        const stakeholders = created?.kind === "created" ? new Set([...created.signatories, ...created.observers]) : new Set<string>();
        const hosted = created?.witnesses.filter((p) => stakeholders.has(p)) ?? [];
        if (hosted.length === 0) {
          ends.push(`${located.id} hosts no stakeholder of it: it saw the contract created and does not see what happens to it next.`);
          lookElsewhere = true;
        } else if (!events.some((entry) => consumes(entry.event)) && here.coverage.complete) {
          const ix = this.currentIndex(located);
          ends.push(`Not archived on ${located.id} up to offset ${ix?.readUpTo ?? "?"}, as far as Sandtable has read.`);
        }
      }
      const searchedElsewhere: string[] = [];
      if (lookElsewhere) {
        for (const unit of others) {
          const other: Located = {
            id: unit.id,
            unit,
            index: this.index.currentInstance(unit.id, unit.instanceId),
            departed: false,
            snapshot: located.snapshot,
          };
          if (other.index === null) continue;
          searchedElsewhere.push(unit.id);
          const there = await this.search(
            ctx,
            other,
            { contractId, template: templateId, filter: filterFor(null), looking: role === "input" ? "creation" : "uses" },
            signal,
          );
          for (const entry of there.events) if (role === "input" ? entry.event.kind === "created" : entry.event.kind !== "created") events.push(entry);
          for (const gap of there.coverage.gaps) ends.push(`On ${unit.id}: ${gap}`);
        }
        if (searchedElsewhere.length > 0 && !events.some((entry) => entry.unit !== located.id))
          ends.push(`Not found on ${searchedElsewhere.join(", ")} either, read as the whole validator.`);
      }
      contracts.push({ contractId, templateId, role, events, searchedElsewhere, ends });
    }

    return {
      unit: located.id,
      updateId,
      party,
      update: { ...update, header },
      contracts,
      before: steps(contracts, "input"),
      after: steps(contracts, "output"),
    };
  }

  // Finds the events on a contract in one unit's history, as the index directs.
  async search(ctx: ServerContext, located: Located, query: SearchQuery, signal?: AbortSignal): Promise<Search> {
    const gaps: string[] = [];
    const ix = this.currentIndex(located);
    if (ix === null || ix.coveredAfter === null || ix.readUpTo === null) {
      return {
        events: [],
        coverage: {
          read: 0,
          template: query.template,
          range: null,
          complete: false,
          gaps: [`Sandtable has not indexed ${located.id}'s updates yet, so its history was not searched.`],
        },
      };
    }
    const matches = templateMatcher(query.template);
    const party = query.filter.kind === "parties" ? query.filter.parties : null;
    let candidates = ix.headersWhere(
      (header) => header.kind !== "topology" && matches(header) && (party === null || header.witnesses.some((p) => party.includes(p))),
      { after: query.after ?? null, before: query.before ?? null },
    );
    if (candidates.length > this.options.maxReads) {
      const skipped = candidates.length - this.options.maxReads;
      // Looking for a creation, the newest come first: it is before the transaction that used it.
      candidates = query.looking === "creation" ? candidates.slice(-this.options.maxReads) : candidates.slice(0, this.options.maxReads);
      gaps.push(
        `${skipped} more update${skipped === 1 ? "" : "s"} ${query.template === null ? "" : "of this template "}${query.looking === "creation" ? "older" : "newer"} than those read were not read: at most ${this.options.maxReads} are read at once.`,
      );
    }

    const api = ctx.nodes.ledger(located.id, READER);
    const call = this.callOptions(signal);
    const events: ContractEvent[] = [];
    let read = 0;
    await eachLimit(candidates, this.options.concurrency, async (header) => {
      try {
        const update = await api.updateById(header.updateId, query.filter, call);
        read += 1;
        if (update === null) return;
        for (const event of update.events)
          if (event.contractId === query.contractId)
            events.push({ unit: located.id, updateId: update.header.updateId, offset: update.header.offset, recordTime: update.header.recordTime, event });
      } catch (error) {
        if (signal?.aborted) throw error;
        gaps.push(`Reading update ${header.updateId} at offset ${header.offset} failed: ${describe(error)}`);
      }
    });
    events.sort((a, b) => a.offset - b.offset || eventOrder(a.event) - eventOrder(b.event));

    // What the index did not cover, where it matters.
    const createdFound = events.some((entry) => entry.event.kind === "created");
    const archivedFound = events.some((entry) => consumes(entry.event));
    const after = query.after ?? 0;
    const prunedUpTo = ix.prunedGap?.toOffset ?? null;
    if (query.looking !== "uses" && !createdFound) {
      if (ix.coveredAfter > after && ix.coveredAfter !== prunedUpTo)
        gaps.push(`Updates up to offset ${ix.coveredAfter} are older than Sandtable's index of ${located.id} holds, and were not searched.`);
      if (prunedUpTo !== null && prunedUpTo > after) gaps.push(`${located.id}'s node pruned its history up to offset ${prunedUpTo}, before Sandtable read it.`);
    }
    if (query.looking !== "creation" && !archivedFound && ix.state !== "live" && ix.state !== "lagging")
      gaps.push(`Sandtable's collector of ${located.id} is ${ix.state}: updates after offset ${ix.readUpTo} were not searched.`);
    const range = {
      from: Math.max(ix.coveredAfter, query.after ?? 0) + 1,
      to: query.before === undefined || query.before === null ? ix.readUpTo : Math.min(ix.readUpTo, query.before - 1),
    };
    return { events, coverage: { read, template: query.template, range, complete: gaps.length === 0, gaps } };
  }

  // Looks for a contract among the active contracts at the ledger end, a page at a time.
  private async findActive(
    api: LedgerApi,
    unit: string,
    contractId: string,
    filter: UpdateFilter,
    call: LedgerCallOptions,
  ): Promise<{ contract: ActiveContract | null; atOffset: number; read: number; complete: boolean; failed: string | null }> {
    let atOffset = 0;
    let read = 0;
    try {
      atOffset = (await api.ledgerEnd([], call)).offset;
      let token: string | null = null;
      for (let page = 0; page < this.options.acsPages; page += 1) {
        const answer = await api.activeContracts({ atOffset, filter, pageSize: this.options.acsPageSize, pageToken: token }, call);
        read += answer.contracts.length;
        const contract = answer.contracts.find((candidate) => candidate.contractId === contractId);
        if (contract) return { contract, atOffset, read, complete: true, failed: null };
        token = answer.nextPageToken;
        if (token === null) return { contract: null, atOffset, read, complete: true, failed: null };
      }
      return { contract: null, atOffset, read, complete: false, failed: null };
    } catch (error) {
      if (call.signal?.aborted) throw error;
      return { contract: null, atOffset, read, complete: false, failed: `Reading ${unit}'s active contracts failed: ${describe(error)}` };
    }
  }

  private currentIndex(located: Located): UnitIndex | null {
    if (located.index !== null) return located.index;
    if (located.unit === null) return null;
    return this.index.currentInstance(located.id, located.unit.instanceId);
  }

  private callOptions(signal: AbortSignal | undefined): LedgerCallOptions {
    return { signal, timeoutMs: this.options.callTimeoutMs };
  }
}

// Whether an event ends the contract: a consuming exercise, or an archive.
export function consumes(event: LedgerEvent): boolean {
  return event.kind === "archived" || (event.kind === "exercised" && event.consuming);
}

function eventOrder(event: LedgerEvent): number {
  return event.kind === "created" ? 0 : event.kind === "exercised" ? 1 : 2;
}

// Whether an update's header touches the template a search narrows to: any version of it.
function templateMatcher(template: string | null): (header: UpdateHeader) => boolean {
  if (template === null) return () => true;
  const name = parseTemplateRef(template) ?? splitTemplateIdAsRef(template);
  if (name === null) return () => true;
  return (header) =>
    header.templates.some((candidate) => {
      const id = splitTemplateId(candidate);
      return id !== null && id.module === name.module && id.entity === name.entity;
    });
}

function splitTemplateIdAsRef(template: string): { module: string; entity: string } | null {
  const id = splitTemplateId(template);
  return id === null ? null : { module: id.module, entity: id.entity };
}

// The transactions around the workflow's one, grouped by update id across units, oldest first.
function steps(contracts: readonly WorkflowContract[], role: "input" | "output"): WorkflowStep[] {
  const byId = new Map<string, WorkflowStep>();
  for (const contract of contracts) {
    if (contract.role !== role) continue;
    for (const entry of contract.events) {
      let step = byId.get(entry.updateId);
      if (!step) {
        step = { updateId: entry.updateId, recordTime: entry.recordTime, seenOn: [], relation: role === "input" ? "before" : "after", events: [] };
        byId.set(entry.updateId, step);
      }
      if (!step.seenOn.some((seen) => seen.unit === entry.unit)) step.seenOn.push({ unit: entry.unit, offset: entry.offset });
      const event = entry.event;
      if (!step.events.some((known) => known.contractId === event.contractId && known.kind === event.kind))
        step.events.push({
          contractId: event.contractId,
          templateId: event.templateId,
          kind: event.kind,
          choice: event.kind === "exercised" ? event.choice : null,
          consuming: consumes(event),
        });
    }
  }
  return [...byId.values()].sort((a, b) => a.recordTime.localeCompare(b.recordTime));
}

async function eachLimit<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next] as T;
      next += 1;
      await run(item);
    }
  });
  await Promise.all(workers);
}
