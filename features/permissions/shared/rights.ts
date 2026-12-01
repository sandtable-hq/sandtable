// Ledger API user rights: how a request names them, how they read in sentences, and what each one
// lets a user do. Pure, for the server, the web screens, and the CLI alike.
//
// What a right allows is taken from "Access Tokens and Rights" (docs.canton.network,
// /appdev/deep-dives/authorization) and the JSON Ledger API reference for /v2/users/{id}/rights,
// both read on 2026-11-30:
//
// - canReadAs(p): read what p can see.
// - canActAs(p): the same as canReadAs(p), and submit commands as p. It also contains canExecuteAs(p).
// - canExecuteAs(p): prepare and execute submissions as p, without reading.
// - canReadAsAnyParty, canExecuteAsAnyParty: the same for every party on the participant.
// - CanActAsAnyParty: authorize commands as any party on the participant.
// - ParticipantAdmin: administer the participant: users, parties, packages. It does not let a user
//   act or read as a party.
// - IdentityProviderAdmin: administer the users and parties of the user's identity provider.
//
// The documents do not say whether CanActAsAnyParty includes reading and executing as any party, as
// canActAs(p) does for one party. Sandtable assumes it does, as the testkit's fake does, and
// marks every answer that rests on that as "assumed". A proof read on the node settles it.

import type { LedgerRight } from "@sandtable/model";

export const PARTY_RIGHT_KINDS = ["actAs", "readAs", "executeAs"] as const;
export type PartyRightKind = (typeof PARTY_RIGHT_KINDS)[number];

export const OTHER_RIGHT_KINDS = ["actAsAnyParty", "readAsAnyParty", "executeAsAnyParty", "participantAdmin", "identityProviderAdmin"] as const;
export type OtherRightKind = (typeof OTHER_RIGHT_KINDS)[number];

export type RightKind = LedgerRight["kind"];
export const RIGHT_KINDS: readonly RightKind[] = [...PARTY_RIGHT_KINDS, ...OTHER_RIGHT_KINDS];

// A right as a request names it. A party right names an alias or a party id, which the server
// resolves on the validator the request is about.
export type RightRequest = { kind: PartyRightKind; party: string } | { kind: OtherRightKind };

// Upstream's names (PLAN.md section 4).
export const UPSTREAM_RIGHT_NAMES: Readonly<Record<RightKind, string>> = {
  actAs: "CanActAs",
  readAs: "CanReadAs",
  executeAs: "CanExecuteAs",
  actAsAnyParty: "CanActAsAnyParty",
  readAsAnyParty: "CanReadAsAnyParty",
  executeAsAnyParty: "CanExecuteAsAnyParty",
  participantAdmin: "ParticipantAdmin",
  identityProviderAdmin: "IdentityProviderAdmin",
};

export function isPartyRightKind(kind: string): kind is PartyRightKind {
  return (PARTY_RIGHT_KINDS as readonly string[]).includes(kind);
}

export function isPartyRight<Right extends { kind: string }>(right: Right): right is Right & { kind: PartyRightKind; party: string } {
  return isPartyRightKind(right.kind) && "party" in right;
}

// Words of a right name without case, hyphens, underscores, spaces, or a leading "can", so "act-as",
// "actAs", "CanActAs", and "act_as" are one name. "idp-admin" is a short form of identityProviderAdmin.
function squash(text: string): string {
  const flat = text.toLowerCase().replace(/[-_\s]/g, "");
  return flat.startsWith("can") ? flat.slice(3) : flat;
}

const BY_SQUASHED: ReadonlyMap<string, RightKind> = new Map([
  ...RIGHT_KINDS.map((kind) => [squash(kind), kind] as const),
  ["idpadmin", "identityProviderAdmin"],
]);

export function parseRightKind(text: string): RightKind | null {
  return BY_SQUASHED.get(squash(text.trim())) ?? null;
}

export type ParsedRight = { ok: true; right: RightRequest } | { ok: false; error: string };

// "actAs:alice", "act-as:alice::1220…", "CanReadAs:bob", "readAsAnyParty", "participant-admin". The
// party is everything after the first colon, so a party id with its "::" stays whole. A party given
// separately, as the CLI's `can` command does, is used when the text names none.
export function parseRight(text: string, party?: string): ParsedRight {
  const trimmed = text.trim();
  const colon = trimmed.indexOf(":");
  const name = colon === -1 ? trimmed : trimmed.slice(0, colon);
  const inline = colon === -1 ? "" : trimmed.slice(colon + 1).trim();
  const kind = parseRightKind(name);
  if (kind === null) return { ok: false, error: `"${name}" is not a right. Rights are ${RIGHT_KINDS.join(", ")}` };
  const named = inline !== "" ? inline : (party ?? "").trim();
  if (isPartyRightKind(kind)) {
    if (named === "") return { ok: false, error: `${kind} needs a party: ${kind}:<alias or party id>` };
    return { ok: true, right: { kind, party: named } };
  }
  if (named !== "") return { ok: false, error: `${kind} is about every party, so it names none` };
  return { ok: true, right: { kind } };
}

// The text form parseRight reads back.
export function formatRight(right: RightRequest | LedgerRight): string {
  return "party" in right ? `${right.kind}:${right.party}` : right.kind;
}

export function rightKey(right: RightRequest | LedgerRight): string {
  return "party" in right ? `${right.kind}\u0000${right.party}` : right.kind;
}

export function sameRight(a: RightRequest | LedgerRight, b: RightRequest | LedgerRight): boolean {
  return rightKey(a) === rightKey(b);
}

export function uniqueRights<Right extends RightRequest | LedgerRight>(rights: readonly Right[]): Right[] {
  const seen = new Set<string>();
  return rights.filter((right) => {
    const key = rightKey(right);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// How a party is named in a sentence. Callers pass one that prefers aliases.
export type PartyName = (party: string) => string;
const asIs: PartyName = (party) => party;

// The right as a short label, for chips and lists: "act as alice", "read as any party".
export function describeRight(right: RightRequest | LedgerRight, name: PartyName = asIs): string {
  switch (right.kind) {
    case "actAs":
    case "readAs":
    case "executeAs":
      return `${right.kind === "actAs" ? "act" : right.kind === "readAs" ? "read" : "execute"} as ${"party" in right ? name(right.party) : "?"}`;
    case "actAsAnyParty":
      return "act as any party";
    case "readAsAnyParty":
      return "read as any party";
    case "executeAsAnyParty":
      return "execute as any party";
    case "participantAdmin":
      return "participant admin";
    case "identityProviderAdmin":
      return "identity provider admin";
  }
}

// What a right lets its holder do, for sentences: "submit commands as alice".
export function describeAbility(ability: RightRequest | LedgerRight, name: PartyName = asIs): string {
  const party = "party" in ability ? name(ability.party) : "";
  switch (ability.kind) {
    case "actAs":
      return `submit commands as ${party}`;
    case "readAs":
      return `read the ledger as ${party}`;
    case "executeAs":
      return `execute prepared transactions as ${party}`;
    case "actAsAnyParty":
      return "submit commands as any party";
    case "readAsAnyParty":
      return "read the ledger as any party";
    case "executeAsAnyParty":
      return "execute prepared transactions as any party";
    case "participantAdmin":
      return "administer the participant: users, rights, parties, and packages";
    case "identityProviderAdmin":
      return "administer the users and parties of its identity provider";
  }
}

// ---------------------------------------------------------------------------------------------
// What a user's rights allow

// Why a held right allows something: it is that right ("direct"), the documents say it includes it
// ("documented"), or Sandtable assumes so ("assumed", see the top of this file).
export type GrantBasis = "direct" | "documented" | "assumed";

export interface Grant {
  right: LedgerRight;
  basis: GrantBasis;
}

export const BASIS_NOTES: Readonly<Record<GrantBasis, string>> = {
  direct: "The user holds this right",
  documented: "The Ledger API documents that this right includes it",
  assumed: "The Ledger API documents do not say. Sandtable assumes act-as-any-party includes it, as act-as does for one party",
};

// The rights among `rights` that let a user do what `ability` names, strongest basis first. Empty
// when nothing does. `ability` is a right: holding it, or a right that includes it, is the ability.
export function grantsOf(rights: readonly LedgerRight[], ability: LedgerRight): Grant[] {
  const grants: Grant[] = [];
  const add = (match: (right: LedgerRight) => boolean, basis: GrantBasis): void => {
    for (const right of rights) if (match(right) && !grants.some((grant) => sameRight(grant.right, right))) grants.push({ right, basis });
  };
  const party = "party" in ability ? ability.party : null;
  const onParty = (kind: PartyRightKind) => (right: LedgerRight) => right.kind === kind && "party" in right && right.party === party;
  const kind = (wanted: RightKind) => (right: LedgerRight) => right.kind === wanted;
  switch (ability.kind) {
    case "actAs":
      add(onParty("actAs"), "direct");
      add(kind("actAsAnyParty"), "documented");
      break;
    case "readAs":
      add(onParty("readAs"), "direct");
      add(onParty("actAs"), "documented");
      add(kind("readAsAnyParty"), "documented");
      add(kind("actAsAnyParty"), "assumed");
      break;
    case "executeAs":
      add(onParty("executeAs"), "direct");
      add(onParty("actAs"), "documented");
      add(kind("executeAsAnyParty"), "documented");
      add(kind("actAsAnyParty"), "assumed");
      break;
    case "actAsAnyParty":
    case "participantAdmin":
    case "identityProviderAdmin":
      add(kind(ability.kind), "direct");
      break;
    case "readAsAnyParty":
    case "executeAsAnyParty":
      add(kind(ability.kind), "direct");
      add(kind("actAsAnyParty"), "assumed");
      break;
  }
  return grants;
}

// What holding a right lets a user do, as abilities: act-as includes reading and executing as the
// same party, act-as-any-party the same for every party.
export function abilitiesOf(right: LedgerRight): LedgerRight[] {
  switch (right.kind) {
    case "actAs":
      return [right, { kind: "readAs", party: right.party }, { kind: "executeAs", party: right.party }];
    case "actAsAnyParty":
      return [right, { kind: "readAsAnyParty" }, { kind: "executeAsAnyParty" }];
    default:
      return [right];
  }
}

export interface RevokeEffect {
  right: LedgerRight;
  // False when the user does not hold the right, so revoking it changes nothing.
  held: boolean;
  // What the user can no longer do once it is gone.
  lost: LedgerRight[];
  // What the right allowed that the user can still do through another right it keeps.
  kept: { ability: LedgerRight; through: Grant[] }[];
}

// What revoking `revoked` from a user holding `current` takes away, right by right. A right the user
// keeps can still allow what a revoked one did, as act-as allows reading.
export function revokeEffects(current: readonly LedgerRight[], revoked: readonly LedgerRight[]): RevokeEffect[] {
  const remaining = current.filter((right) => !revoked.some((gone) => sameRight(gone, right)));
  return uniqueRights(revoked).map((right) => {
    const held = current.some((has) => sameRight(has, right));
    const effect: RevokeEffect = { right, held, lost: [], kept: [] };
    if (!held) return effect;
    for (const ability of abilitiesOf(right)) {
      const through = grantsOf(remaining, ability);
      if (through.length === 0) effect.lost.push(ability);
      else effect.kept.push({ ability, through });
    }
    return effect;
  });
}
