// Who can act, read, or execute as each party, on each validator. Read from every validator's users
// and rights as Sandtable's admin user. A user of any validator can hold a right for any party, so
// every validator is listed for every party. A validator that could not be read is unknown for every
// party, and parties hosted only there may be missing: the answer says which.

import type { LedgerRight, NetworkSpec, NetworkState, ServerContext } from "@sandtable/model";
import { isPartyId } from "../shared/requests.ts";
import { grantsOf } from "../shared/rights.ts";
import type { PartiesResponse, PartyAccess, UnitAccess, UserAccess } from "../shared/types.ts";
import { readUnits, requireValidator, validatorsOf, sandtableRole, type UnitRead } from "./context.ts";
import { notFound } from "./errors.ts";
import { aliasAnywhere, aliasOn, resolveAlias } from "./parties.ts";
import { seedUserOf } from "./users.ts";

export function accessOf(read: UnitRead, partyId: string, spec: NetworkSpec): UserAccess[] {
  const of = (kind: "actAs" | "readAs" | "executeAs", rights: readonly LedgerRight[]) => grantsOf(rights, { kind, party: partyId });
  return read.users
    .map((user) => ({
      user: user.id,
      sandtable: sandtableRole(user.id) !== null,
      inSpec: seedUserOf(spec, read.unit, user.id) !== undefined,
      actAs: of("actAs", user.rights),
      readAs: of("readAs", user.rights),
      executeAs: of("executeAs", user.rights),
    }))
    .filter((access) => access.actAs.length + access.readAs.length + access.executeAs.length > 0);
}

export async function listPartyAccess(ctx: ServerContext, query: { party?: string | undefined; unit?: string | undefined }): Promise<PartiesResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  const unitFilter = query.unit !== undefined && query.unit !== "" ? query.unit : null;
  const partyQuery = query.party !== undefined && query.party.trim() !== "" ? query.party.trim() : null;
  if (unitFilter !== null) requireValidator(spec, unitFilter);
  const validators = validatorsOf(spec);
  const reads = await readUnits(ctx, validators);
  const ok = reads.flatMap((result) => (result.status === "ok" ? [result.read] : []));
  const unknown = reads.flatMap((result) => (result.status === "unknown" ? [{ unit: result.unit, reason: result.reason }] : []));
  const notes: string[] = [];

  // Where each party is hosted: from the validators that were read, then from what state recorded for
  // the ones that were not.
  const host = new Map<string, string>();
  for (const read of ok) for (const id of read.localParties) if (!host.has(id)) host.set(id, read.unit);
  for (const { unit } of unknown) for (const id of Object.values(state.units[unit]?.parties ?? {})) if (!host.has(id)) host.set(id, unit);
  // Parties named by a right, hosted or not: a right can outlive its party's validator.
  const ids = new Set(host.keys());
  for (const read of ok) for (const user of read.users) for (const right of user.rights) if ("party" in right) ids.add(right.party);

  const aliasOf = (id: string): string | null => {
    const unit = host.get(id);
    return unit === undefined ? aliasAnywhere(state, id) : aliasOn(state, unit, id);
  };

  let chosen = [...ids];
  if (partyQuery !== null) {
    chosen = isPartyId(partyQuery) ? [partyQuery] : chosen.filter((id) => aliasOf(id) === partyQuery);
    if (chosen.length === 0) {
      if (unknown.length === 0) throw notFound(`No validator hosts a party with the alias "${partyQuery}", and no right names one`);
      notes.push(
        `No party with the alias "${partyQuery}" was found on the validators that were read. ${unknown.map((entry) => entry.unit).join(", ")} could not be read, so it may be hosted there.`,
      );
    }
  }
  if (unitFilter !== null) {
    chosen = chosen.filter((id) => host.get(id) === unitFilter);
    if (unknown.some((entry) => entry.unit === unitFilter))
      notes.push(`${unitFilter} could not be read. Its parties are listed from what state recorded, which leaves out parties made outside Sandtable's seed.`);
  }
  if (unknown.length > 0 && partyQuery === null)
    notes.push(`${unknown.map((entry) => entry.unit).join(", ")} could not be read: parties hosted there may be missing, and their users are unknown.`);

  const order = (id: string): number => {
    const unit = host.get(id);
    return unit === undefined ? validators.length : validators.indexOf(unit);
  };
  const localOf = new Map(ok.map((read) => [read.unit, read.localParties] as const));
  const parties = chosen
    .sort((a, b) => order(a) - order(b) || (aliasOf(a) ?? a).localeCompare(aliasOf(b) ?? b))
    .map((id): PartyAccess => {
      const hostUnit = host.get(id);
      const units = reads.map((result): UnitAccess =>
        result.status === "ok"
          ? { unit: result.unit, status: "ok", hosted: result.read.localParties.includes(id), users: accessOf(result.read, id, spec) }
          : { unit: result.unit, status: "unknown", reason: result.reason },
      );
      return {
        id,
        alias: aliasOf(id),
        hostedOn: ok.filter((read) => read.localParties.includes(id)).map((read) => read.unit),
        inSpec: hostUnit !== undefined && isInSpec(id, hostUnit, spec, state, localOf.get(hostUnit) ?? []),
        units,
      };
    });
  return { query: partyQuery, parties, unknown, notes };
}

function isInSpec(partyId: string, unit: string, spec: NetworkSpec, state: Readonly<NetworkState>, localParties: readonly string[]): boolean {
  return spec.seed.parties.some((party) => party.on === unit && resolveAlias(party.alias, unit, state, localParties) === partyId);
}
