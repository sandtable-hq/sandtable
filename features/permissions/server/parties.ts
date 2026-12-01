// Party names. Requests and the spec name parties by alias, nodes by id. An alias resolves on one
// validator the way the seed's probe finds a party (PLAN.md section 7.5): the id state recorded for
// it, then a local party whose hint is the alias. Sandtable allocates parties with the alias as
// the hint, so a party made from the UI and one made by the seed find each other.

import { PARTY_ALIAS, partyHint, type LedgerApi, type NetworkSpec, type NetworkState, type SpecRight, type LedgerRight } from "@sandtable/model";
import { hintOf, isPartyId, shortParty } from "../shared/requests.ts";
import type { PartyRef } from "../shared/types.ts";
import { invalid } from "./errors.ts";

// The alias of a party id on a unit: the one state recorded, or its hint when that is a valid alias.
export function aliasOn(state: Readonly<NetworkState>, unit: string, partyId: string): string | null {
  const recorded = Object.entries(state.units[unit]?.parties ?? {}).find(([, id]) => id === partyId)?.[0];
  if (recorded !== undefined) return recorded;
  const hint = hintOf(partyId);
  return PARTY_ALIAS.test(hint) ? hint : null;
}

// The alias of a party id anywhere in the network, for naming it in sentences.
export function aliasAnywhere(state: Readonly<NetworkState>, partyId: string): string | null {
  for (const unit of Object.values(state.units)) {
    const recorded = Object.entries(unit.parties).find(([, id]) => id === partyId)?.[0];
    if (recorded !== undefined) return recorded;
  }
  const hint = hintOf(partyId);
  return PARTY_ALIAS.test(hint) ? hint : null;
}

// The party an alias names on a unit, or null when it names none there.
export function resolveAlias(alias: string, unit: string, state: Readonly<NetworkState>, localParties: readonly string[]): string | null {
  return state.units[unit]?.parties[alias] ?? localParties.find((id) => hintOf(id) === alias) ?? null;
}

// Names a party in a sentence: its alias, or a short id.
export function partyNamer(state: Readonly<NetworkState>): (partyId: string) => string {
  return (partyId) => aliasAnywhere(state, partyId) ?? shortParty(partyId);
}

export function partyRef(state: Readonly<NetworkState>, unit: string, partyId: string): PartyRef {
  return { id: partyId, alias: aliasOn(state, unit, partyId) };
}

// Turns aliases and party ids into party ids for a unit. An alias must name a party on the unit; a
// party id is taken as it is, since a right can name any party. Every name that cannot be resolved is
// reported at once. `local` is read only when an alias is not in state.
export async function resolveNames(
  names: readonly string[],
  unit: string,
  state: Readonly<NetworkState>,
  local: () => Promise<string[]>,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const unknown: string[] = [];
  let parties: string[] | null = null;
  for (const name of names) {
    if (isPartyId(name)) {
      resolved.set(name, name);
      continue;
    }
    const recorded = state.units[unit]?.parties[name];
    if (recorded !== undefined) {
      resolved.set(name, recorded);
      continue;
    }
    parties ??= await local();
    const found = resolveAlias(name, unit, state, parties);
    if (found === null) unknown.push(name);
    else resolved.set(name, found);
  }
  if (unknown.length > 0) {
    const elsewhere = unknown
      .map((name) => {
        const host = Object.entries(state.units).find(([, unitState]) => unitState.parties[name] !== undefined)?.[0];
        return host === undefined ? null : `"${name}" is hosted on ${host}`;
      })
      .filter((line): line is string => line !== null);
    const list = unknown.map((name) => `"${name}"`).join(", ");
    throw invalid(
      `${unknown.length === 1 ? "No party has" : "No parties have"} the alias ${list} on ${unit}.${elsewhere.length > 0 ? ` ${elsewhere.join(", ")}: give its party id to name a party hosted elsewhere.` : " Allocate it first, or give the party id."}`,
    );
  }
  return resolved;
}

export async function localPartiesOf(ledger: LedgerApi): Promise<string[]> {
  return (await ledger.parties()).filter((party) => party.local).map((party) => party.party);
}

// A party right as the spec writes it, with the alias resolved on the user's validator. Null when the
// alias names no party there yet.
export function specRightToLedger(right: SpecRight, resolve: (alias: string) => string | null): LedgerRight | null {
  if ("actAs" in right) return partyRight("actAs", resolve(right.actAs));
  if ("readAs" in right) return partyRight("readAs", resolve(right.readAs));
  if ("executeAs" in right) return partyRight("executeAs", resolve(right.executeAs));
  if ("actAsAnyParty" in right) return { kind: "actAsAnyParty" };
  if ("readAsAnyParty" in right) return { kind: "readAsAnyParty" };
  if ("executeAsAnyParty" in right) return { kind: "executeAsAnyParty" };
  return { kind: "participantAdmin" };
}

function partyRight(kind: "actAs" | "readAs" | "executeAs", party: string | null): LedgerRight | null {
  return party === null ? null : { kind, party };
}

export interface PartyStanding {
  id: string;
  unit: string;
  alias: string | null;
  // The spec places its alias on the unit, and the alias resolves to this party.
  inSpec: boolean;
  adoptable: boolean;
  notAdoptable: string | null;
}

// A local party of a unit against the spec and state: whether the spec has it, and if not, whether
// "add to spec" can take it.
export function partyStanding(unit: string, partyId: string, spec: NetworkSpec, state: Readonly<NetworkState>, localParties: readonly string[]): PartyStanding {
  const hint = hintOf(partyId);
  const declaredHere = spec.seed.parties.filter((party) => party.on === unit);
  const alias = aliasOn(state, unit, partyId);
  const inSpec = declaredHere.some((party) => resolveAlias(party.alias, unit, state, localParties) === partyId);
  let notAdoptable: string | null = null;
  if (inSpec) notAdoptable = "It is in the spec";
  else if (state.units[unit]?.identity?.operatorParty === partyId || hint === partyHint(unit))
    notAdoptable = "It is the validator's operator party, which the validator creates for itself";
  else if (alias === null) notAdoptable = `Its hint "${hint}" is not a valid alias`;
  else {
    const declared = spec.seed.parties.find((party) => party.alias === alias);
    if (declared !== undefined && declared.on !== unit) notAdoptable = `The alias "${alias}" is declared on ${declared.on} in the spec`;
    else if (declared !== undefined) notAdoptable = `The spec's alias "${alias}" on ${unit} names another party`;
  }
  return { id: partyId, unit, alias, inSpec, adoptable: notAdoptable === null, notAdoptable };
}
