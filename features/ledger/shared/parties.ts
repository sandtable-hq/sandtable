// Party aliases: the names the spec's seed gives parties, such as "alice", and the party ids they
// resolved to on each unit, as the connection contract (env) lists them. Pure.
//
// A path segment or a request names a party by alias or by id. A party id always holds "::"
// (hint::fingerprint), and an alias never does, so the two cannot be confused.

export interface AliasEntry {
  alias: string;
  // The unit the seed places the party on.
  unit: string;
  id: string;
}

// The aliases of every unit in an env, in its order.
export function aliasesFromEnv(env: { units: readonly { id: string; parties: Readonly<Record<string, string>> }[] }): AliasEntry[] {
  return env.units.flatMap((unit) => Object.entries(unit.parties).map(([alias, id]) => ({ alias, unit: unit.id, id })));
}

export function isPartyId(text: string): boolean {
  return text.includes("::");
}

export type PartyResolution =
  { kind: "id"; id: string; alias: string | null } | { kind: "alias"; id: string; alias: string; unit: string } | { kind: "unknown-alias"; alias: string };

// An alias is resolved on the unit first, then on any unit: aliases are unique within a spec, and a
// party hosted on one unit can be looked at on another that sees its transactions.
export function resolvePartyRef(ref: string, unit: string | null, aliases: readonly AliasEntry[]): PartyResolution {
  const text = ref.trim();
  if (isPartyId(text)) return { kind: "id", id: text, alias: aliasOf(text, aliases) };
  const match = aliases.find((entry) => entry.alias === text && entry.unit === unit) ?? aliases.find((entry) => entry.alias === text);
  return match ? { kind: "alias", id: match.id, alias: match.alias, unit: match.unit } : { kind: "unknown-alias", alias: text };
}

export function aliasOf(id: string, aliases: readonly AliasEntry[]): string | null {
  return aliases.find((entry) => entry.id === id)?.alias ?? null;
}

// What a path segment should say for a party: its alias when it has one, so links read well.
export function partySegment(id: string, aliases: readonly AliasEntry[]): string {
  return aliasOf(id, aliases) ?? id;
}
