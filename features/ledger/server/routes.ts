// Route handlers. Update lists come from the index, and history older than the index holds from
// the node. Update bodies, a party's view, active contracts, and parties are always read from the
// node: the index is for navigation, the node is for truth (PLAN.md section 8.2).

import {
  ADMIN_USER,
  handler,
  NodeError,
  type NetworkSnapshot,
  type Party,
  type RegisteredRoute,
  type ServerContext,
  type UnitSnapshot,
  type UpdateFilter,
} from "@sandtable/model";
import {
  ActiveContractsRequestSchema,
  DEFAULT_CONTRACT_PAGE,
  DEFAULT_UPDATE_PAGE,
  ledgerRoutes,
  UpdateLookupRequestSchema,
  UpdatePageRequestSchema,
  type UnitUpdateResult,
  type UpdatePage,
} from "../shared/index.ts";
import { ANY_PARTY, describe, headerOf, presenceOf, READER, readerLedger, type UnitPresence } from "./collector.ts";
import { nodeFailure, RouteError } from "./errors.ts";
import type { LedgerIndex, UnitIndex } from "./store.ts";
import { isParticipantUnit, listStatuses, notCollected } from "./supervisor.ts";

export interface RouteDeps {
  index: LedgerIndex;
  // The snapshot the collectors last saw, used when the network cannot be read right now.
  lastSnapshot(): NetworkSnapshot | null;
}

export function createRoutes(deps: RouteDeps): RegisteredRoute[] {
  const { index } = deps;

  const collectors = handler(ledgerRoutes.collectors, undefined, async (_request, ctx) => {
    const snapshot = await ctx.network.snapshot().catch(() => deps.lastSnapshot());
    return listStatuses(index, snapshot);
  });

  const updates = handler(ledgerRoutes.updates, UpdatePageRequestSchema, async ({ params, body }, ctx): Promise<UpdatePage> => {
    const located = await locate(ctx, index, params.unit);
    const limit = body.limit ?? DEFAULT_UPDATE_PAGE;
    const party = body.party ?? null;
    const before = body.before ?? null;
    const ix = located.index;
    const page = {
      unit: located.id,
      instanceId: ix?.instanceId ?? located.unit?.instanceId ?? null,
      departed: located.departed,
      party,
      before,
      collector: ix ? ix.status() : notCollected(located.unit as UnitSnapshot),
    };

    // From the index, while the page lies inside the range it covers.
    if (ix && ix.coveredAfter !== null && (before === null || before - 1 > ix.coveredAfter)) {
      const found = ix.page({ before, limit, party });
      const last = found.headers[found.headers.length - 1];
      const prunedUpTo = ix.prunedGap?.toOffset ?? null;
      let nextBefore: number | null = null;
      if (found.more && last) nextBefore = last.offset;
      // Older history is on the node, unless coverage starts right after what the node pruned.
      else if (ix.coveredAfter > 0 && !located.departed && ix.coveredAfter !== prunedUpTo) nextBefore = ix.coveredAfter + 1;
      return { ...page, headers: found.headers, source: "index", nextBefore, prunedUpTo };
    }
    // A removed unit's node cannot be asked for older history.
    if (located.departed) return { ...page, headers: [], source: "index", nextBefore: null, prunedUpTo: null };

    // From the node: the `limit` offsets below `before`. Offsets increase strictly, so that window
    // holds at most `limit` updates, and one page returns all of them.
    requireNode(located, "updates");
    // The window never reaches below the node's pruning offset, which would fail.
    try {
      const api = readerLedger(ctx.nodes, located.id);
      const pruned = await api.latestPrunedOffset();
      const upper = before ?? (await api.ledgerEnd([])).offset + 1;
      const after = Math.max(pruned, upper - 1 - limit);
      const prunedUpTo = pruned > 0 ? pruned : null;
      if (upper - 1 <= pruned) return { ...page, headers: [], source: "node", nextBefore: null, prunedUpTo };
      const read = await api.updatesPage({ afterOffset: after, maxPageSize: limit, filter: filterFor(party) });
      const headers = read.updates
        .filter((update) => update.header.offset < upper)
        .map((update) => headerOf(located.id, update))
        .sort((a, b) => b.offset - a.offset);
      return { ...page, headers, source: "node", nextBefore: after > pruned ? after + 1 : null, prunedUpTo };
    } catch (error) {
      throw nodeFailure(error, located.id, "reading updates");
    }
  });

  const lookup = handler(ledgerRoutes.lookup, UpdateLookupRequestSchema, async ({ params, body }, ctx) => {
    const party = body.party ?? null;
    const filter = filterFor(party);
    const snapshot = await ctx.network.snapshot().catch(() => null);
    let targets: { id: string; presence: UnitPresence }[];
    if (body.unit !== undefined) {
      const unit = snapshot?.units.find((u) => u.id === body.unit) ?? null;
      if (snapshot && !unit) {
        if (index.find(body.unit))
          return { updateId: params.updateId, party, results: [{ unit: body.unit, outcome: "unknown", reason: "The unit was removed." }] };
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
    return { updateId: params.updateId, party, results };
  });

  const activeContracts = handler(ledgerRoutes.activeContracts, ActiveContractsRequestSchema, async ({ params, body }, ctx) => {
    if (body.pageToken !== undefined && body.offset === undefined) {
      throw new RouteError("invalid-request", "A page token is only valid at the offset of the page it came from. Give that offset too.");
    }
    const located = await locate(ctx, index, params.unit);
    requireNode(located, "active contracts");
    const party = body.party ?? null;
    try {
      const api = ctx.nodes.ledger(located.id, READER);
      const atOffset = body.offset ?? (await api.ledgerEnd([])).offset;
      const page = await api.activeContracts({
        atOffset,
        filter: filterFor(party),
        pageSize: body.pageSize ?? DEFAULT_CONTRACT_PAGE,
        pageToken: body.pageToken ?? null,
      });
      return { unit: located.id, atOffset, party, contracts: page.contracts, nextPageToken: page.nextPageToken };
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

  return [collectors, updates, lookup, activeContracts, parties];
}

interface Located {
  id: string;
  // Null when the unit is not in the network snapshot: removed, or the snapshot could not be read.
  unit: UnitSnapshot | null;
  // The index of the unit's current instance, or of its newest departed one.
  index: UnitIndex | null;
  departed: boolean;
}

async function locate(ctx: ServerContext, index: LedgerIndex, id: string): Promise<Located> {
  const known = index.find(id);
  let snapshot: NetworkSnapshot;
  try {
    snapshot = await ctx.network.snapshot();
  } catch (error) {
    if (known) return { id, unit: null, index: known, departed: known.departedAt !== null };
    throw new RouteError("internal", `The network status could not be read, and Sandtable has no record of ${id}: ${describe(error)}`, { unit: id });
  }
  const unit = snapshot.units.find((u) => u.id === id) ?? null;
  if (unit) {
    if (!isParticipantUnit(unit))
      throw new RouteError("invalid-request", `${id} is a ${unit.kind} unit, which has no participant and no ledger.`, { unit: id });
    // Headers of an earlier instance of the same unit id belong to another participant.
    const current = known && known.departedAt === null && known.instanceId === unit.instanceId ? known : null;
    return { id, unit, index: current, departed: false };
  }
  if (known) return { id, unit: null, index: known, departed: true };
  throw new RouteError("not-found", `There is no unit named ${id}.`, { unit: id });
}

// Refuses a node read that cannot succeed, with the reason, instead of waiting for it to fail.
function requireNode(located: Located, what: string): void {
  if (located.departed) throw new RouteError("not-found", `${located.id} was removed, so its node cannot be asked for ${what}.`, { unit: located.id });
  if (!located.unit) return;
  const presence = presenceOf(located.unit);
  if (presence.kind !== "active") {
    throw new RouteError("node-unreachable", `${located.id} cannot be asked for ${what}. ${presence.reason}`, { unit: located.id, reason: presence.kind });
  }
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

function filterFor(party: string | null): UpdateFilter {
  return party === null ? ANY_PARTY : { kind: "parties", parties: [party] };
}
