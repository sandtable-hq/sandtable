// Finding the unit a request names: in the network snapshot, and in Sandtable's index, which keeps
// removed units' headers. Shared by the routes.

import type { NetworkSnapshot, ServerContext, UnitSnapshot, UpdateFilter } from "@sandtable/model";
import { ANY_PARTY, describe, presenceOf } from "./collector.ts";
import { RouteError } from "./errors.ts";
import type { LedgerIndex, UnitIndex } from "./store.ts";
import { isParticipantUnit } from "./supervisor.ts";

export interface Located {
  id: string;
  // Null when the unit is not in the network snapshot: removed, or the snapshot could not be read.
  unit: UnitSnapshot | null;
  // The index of the unit's current instance, or of its newest departed one.
  index: UnitIndex | null;
  departed: boolean;
  // The snapshot it was found in. Null when the network could not be read.
  snapshot: NetworkSnapshot | null;
}

export async function locate(ctx: ServerContext, index: LedgerIndex, id: string): Promise<Located> {
  const known = index.find(id);
  let snapshot: NetworkSnapshot;
  try {
    snapshot = await ctx.network.snapshot();
  } catch (error) {
    if (known) return { id, unit: null, index: known, departed: known.departedAt !== null, snapshot: null };
    throw new RouteError("internal", `The network status could not be read, and Sandtable has no record of ${id}: ${describe(error)}`, { unit: id });
  }
  const unit = snapshot.units.find((u) => u.id === id) ?? null;
  if (unit) {
    if (!isParticipantUnit(unit))
      throw new RouteError("invalid-request", `${id} is a ${unit.kind} unit, which has no participant and no ledger.`, { unit: id });
    // Headers of an earlier instance of the same unit id belong to another participant.
    const current = known && known.departedAt === null && known.instanceId === unit.instanceId ? known : null;
    return { id, unit, index: current, departed: false, snapshot };
  }
  if (known) return { id, unit: null, index: known, departed: true, snapshot };
  throw new RouteError("not-found", `There is no unit named ${id}.`, { unit: id });
}

// Refuses a node read that cannot succeed, with the reason, instead of waiting for it to fail.
export function requireNode(located: Located, what: string): void {
  if (located.departed) throw new RouteError("not-found", `${located.id} was removed, so its node cannot be asked for ${what}.`, { unit: located.id });
  if (!located.unit) return;
  const presence = presenceOf(located.unit);
  if (presence.kind !== "active") {
    throw new RouteError("node-unreachable", `${located.id} cannot be asked for ${what}. ${presence.reason}`, { unit: located.id, reason: presence.kind });
  }
}

export function filterFor(party: string | null): UpdateFilter {
  return party === null ? ANY_PARTY : { kind: "parties", parties: [party] };
}
