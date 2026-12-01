// Parties (PLAN.md sections 7.5 and 7.6). A party is allocated with its alias as the hint, and
// Sandtable's user gets act-as for it so the command form can submit for it. Nothing is written into
// the spec. A party is "in the spec" when the spec places its alias on its validator and the party
// is the one state recorded for that alias, or, before the seed has recorded one, the one with the
// alias as its hint, which is the party the seed's probe would find.

import { partyHint, type LedgerApi, type NetworkSpec, type NetworkState, type ServerContext } from "@sandtable/model";
import { hintForAlias, hintOf, isAlias, isPartyId, type AllocatePartyRequest } from "../shared/requests.ts";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import { SANDTABLE_USER, type AllocatePartyResponse, type PartyListResponse, type PartyRow, type UnitParties } from "../shared/types.ts";
import { adminLedger, requireValidator, validatorsOf } from "./context.ts";
import { invalid, unknownReason } from "./errors.ts";

// Describes one local party of a validator against the spec and state.
export function partyRow(unit: string, partyId: string, spec: NetworkSpec, state: Readonly<NetworkState>): PartyRow {
  const hint = hintOf(partyId);
  const unitState = state.units[unit];
  const recorded = unitState?.parties ?? {};
  const declaredHere = spec.seed.parties.filter((party) => party.on === unit);

  let alias = Object.entries(recorded).find(([, id]) => id === partyId)?.[0] ?? null;
  let inSpec = alias !== null && declaredHere.some((party) => party.alias === alias);
  if (!inSpec) {
    const byHint = declaredHere.find((party) => hintForAlias(party.alias) === hint && recorded[party.alias] === undefined);
    if (byHint) {
      alias = byHint.alias;
      inSpec = true;
    }
  }
  if (alias === null && isAlias(hint)) alias = hint;

  let notAdoptable: string | null = null;
  if (inSpec) notAdoptable = "It is in the spec";
  // State records the operator party once the validator joined. Before that, its hint gives it away.
  else if (unitState?.identity?.operatorParty === partyId || hint === partyHint(unit))
    notAdoptable = "It is the validator's operator party, which the validator creates for itself";
  else if (alias === null) notAdoptable = `Its hint "${hint}" is not a valid alias`;
  else {
    const elsewhere = spec.seed.parties.find((party) => party.alias === alias);
    if (elsewhere) notAdoptable = `The alias "${alias}" is already declared on ${elsewhere.on} in the spec`;
  }
  return { id: partyId, unit, alias, local: true, inSpec, hint, adoptable: notAdoptable === null, notAdoptable };
}

export async function localParties(ledger: LedgerApi): Promise<string[]> {
  return (await ledger.parties()).filter((party) => party.local).map((party) => party.party);
}

export async function listParties(ctx: ServerContext): Promise<PartyListResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  const units = await Promise.all(
    validatorsOf(spec).map(async (unit): Promise<UnitParties> => {
      try {
        const ids = await localParties(adminLedger(ctx, unit));
        const parties = ids.map((id) => partyRow(unit, id, spec, state)).sort((a, b) => (a.alias ?? a.id).localeCompare(b.alias ?? b.id));
        const found = new Set(parties.filter((party) => party.inSpec).map((party) => party.alias));
        const missing = spec.seed.parties.filter((party) => party.on === unit && !found.has(party.alias)).map((party) => party.alias);
        return { unit, status: "ok", parties, missing };
      } catch (error) {
        return { unit, status: "unknown", reason: unknownReason(error) };
      }
    }),
  );
  return { units };
}

// Turns aliases and party ids into party ids hosted on the validator. An alias is looked up in what
// state recorded for the validator, then among its local parties by hint. Every name that cannot be
// resolved is reported at once.
export async function resolveParties(names: readonly string[], unit: string, ctx: ServerContext, ledger: LedgerApi): Promise<string[]> {
  const state = await ctx.network.state();
  const recorded = state.units[unit]?.parties ?? {};
  let local: string[] | null = null;
  const resolved: string[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    if (isPartyId(name)) {
      resolved.push(name);
      continue;
    }
    const fromState = recorded[name];
    if (fromState !== undefined) {
      resolved.push(fromState);
      continue;
    }
    local ??= await localParties(ledger);
    const byHint = local.find((id) => hintOf(id) === hintForAlias(name));
    if (byHint === undefined) unknown.push(name);
    else resolved.push(byHint);
  }
  if (unknown.length > 0) {
    const list = unknown.map((name) => `"${name}"`).join(", ");
    throw invalid(`${unknown.length === 1 ? "No party has" : "No parties have"} the alias ${list} on ${unit}. Allocate it first, or give the party id`);
  }
  return [...new Set(resolved)];
}

export async function allocateParty(body: AllocatePartyRequest, ctx: ServerContext): Promise<AllocatePartyResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const ledger = adminLedger(ctx, body.on);
  const hint = hintForAlias(body.alias);
  const notes: string[] = [];

  // Probe: a local party with this hint is the one an earlier call or the seed allocated.
  const before = await localParties(ledger);
  let partyId = before.find((id) => hintOf(id) === hint) ?? null;
  let created = false;
  let grantedActAsTo: string | null = null;
  if (partyId === null) {
    partyId = await ledger.allocateParty(
      body.synchronizerId === undefined ? { hint, grantActAsTo: SANDTABLE_USER } : { hint, grantActAsTo: SANDTABLE_USER, synchronizerId: body.synchronizerId },
    );
    created = true;
    grantedActAsTo = SANDTABLE_USER;
  } else {
    const rights = await ledger.rights(SANDTABLE_USER);
    const id = partyId;
    if (!rights.some((right) => right.kind === "actAs" && right.party === id)) {
      await ledger.grantRights(SANDTABLE_USER, [{ kind: "actAs", party: id }]);
      grantedActAsTo = SANDTABLE_USER;
    }
    notes.push(`${body.on} already hosts ${partyId}, allocated earlier with this hint. No new party was allocated`);
  }

  // Probe again: the node should list it now.
  const after = await localParties(ledger).catch(() => null);
  if (after !== null && !after.includes(partyId)) notes.push(`${body.on} does not list ${partyId} as a local party yet`);
  if (hintOf(partyId) !== hint)
    notes.push(`The node ignored the hint "${hint}". The spec's seed finds parties by hint, so this one cannot be matched to an alias`);

  const row = partyRow(body.on, partyId, spec, state);
  if (row.inSpec) notes.push(`"${row.alias}" is in the spec on ${body.on}. Apply finds this party by its hint and records it`);
  else if (row.notAdoptable !== null) notes.push(`It cannot be added to the spec: ${row.notAdoptable}`);
  if (created) {
    ctx.events.publish(DEPLOY_TOPICS.parties, { unit: body.on, party: partyId });
    ctx.log(`deploy: allocated ${partyId} on ${body.on}`);
  }
  if (grantedActAsTo !== null) ctx.events.publish(DEPLOY_TOPICS.users, { unit: body.on, userId: grantedActAsTo });
  return { created, party: row, grantedActAsTo, notes };
}
