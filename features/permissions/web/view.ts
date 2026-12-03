// The screens' pure logic: chips for rights, how a verdict and a proof read, form checks, links into
// the "try as user" panel, and filtering the party view. No React, so it is tested under Node.

import { USER_ID, USER_ID_RULE, type LedgerRight } from "@sandtable/model";
import type { GlyphShape, Tone } from "@sandtable/ui";
import { listOf, shortParty, type CheckRequest, type CreateUserRequest } from "../shared/requests.ts";
import {
  BASIS_NOTES,
  describeAbility,
  describeRight,
  formatRight,
  isPartyRightKind,
  parseRight,
  RIGHT_KINDS,
  UPSTREAM_RIGHT_NAMES,
  type Grant,
  type GrantBasis,
  type PartyName,
  type RightKind,
  type RightRequest,
} from "../shared/rights.ts";
import { grantStatement } from "../shared/statements.ts";
import type { PartyAccess, PartyRef, ProofStep, UnitAccess, UserAccess, UserView, Verdict } from "../shared/types.ts";

// How many characters of a party id to keep before the cut, so the hint and the start of the
// fingerprint stay readable: "alice::1220abab…abab". Ids without a hint keep ten.
export function partyIdHead(party: string, fingerprint = 8): number {
  const at = party.indexOf("::");
  return at < 0 ? 10 : at + 2 + fingerprint;
}

// Names a party by its alias among `parties`, or by a short id.
export function partyNamer(parties: readonly PartyRef[]): PartyName {
  const aliases = new Map(parties.flatMap((party) => (party.alias === null ? [] : [[party.id, party.alias] as const])));
  return (party) => aliases.get(party) ?? shortParty(party);
}

// The parties a user view names, as PartyRefs, for naming them where the validator's list is not at hand.
export function partiesOfUser(user: UserView): PartyRef[] {
  return user.rights.flatMap((view) => ("party" in view.right ? [{ id: view.right.party, alias: view.alias }] : []));
}

export const RIGHT_KIND_LABELS: Readonly<Record<RightKind, string>> = {
  actAs: "Act as a party",
  readAs: "Read as a party",
  executeAs: "Execute as a party",
  actAsAnyParty: "Act as any party",
  readAsAnyParty: "Read as any party",
  executeAsAnyParty: "Execute as any party",
  participantAdmin: "Participant admin",
  identityProviderAdmin: "Identity provider admin",
};

export const RIGHT_KIND_OPTIONS: readonly { value: RightKind; label: string }[] = RIGHT_KINDS.map((kind) => ({ value: kind, label: RIGHT_KIND_LABELS[kind] }));

// ---------------------------------------------------------------------------------------------
// Rights as chips

export interface Chip {
  key: string;
  label: string;
  // Upstream's name, the party id, and whether the spec has it.
  title: string;
  tone: Tone;
  // The right on the node. Null for a right only the spec declares.
  right: LedgerRight | null;
  inSpec: boolean;
  onNode: boolean;
  revocable: boolean;
}

export function rightChips(user: UserView, name: PartyName): Chip[] {
  const held = user.rights.map((view): Chip => {
    const party = "party" in view.right ? ` ${view.right.party}` : "";
    return {
      key: formatRight(view.right),
      label: describeRight(view.right, (id) => view.alias ?? name(id)),
      title: `${UPSTREAM_RIGHT_NAMES[view.right.kind]}${party}. ${view.inSpec ? "The spec declares it" : "Not in the spec"}`,
      tone: view.inSpec ? "ok" : "neutral",
      right: view.right,
      inSpec: view.inSpec,
      onNode: true,
      revocable: user.sandtable === null,
    };
  });
  const declared = user.specOnly.map((entry): Chip => {
    const text = Object.entries(entry.spec)
      .map(([kind, value]) => (value === true ? kind : `${kind}:${String(value)}`))
      .join("");
    const parsed = parseRight(text);
    return {
      key: `spec:${text}`,
      label: parsed.ok ? describeRight(parsed.right) : text,
      title:
        entry.right === null
          ? "The spec declares it, and its party is not on this validator yet"
          : "The spec declares it, but the node does not report it. Either it is not applied yet, or it was revoked since",
      tone: "attention",
      right: entry.right,
      inSpec: true,
      onNode: false,
      revocable: false,
    };
  });
  return [...held, ...declared];
}

// ---------------------------------------------------------------------------------------------
// Verdicts and proofs

export interface Presentation {
  label: string;
  tone: Tone;
  glyph: GlyphShape;
}

export function presentVerdict(verdict: Verdict): Presentation {
  if (verdict === "allowed") return { label: "Allowed", tone: "ok", glyph: "dot" };
  if (verdict === "denied") return { label: "Denied", tone: "danger", glyph: "cross" };
  return { label: "Unknown", tone: "unknown", glyph: "question" };
}

export interface StepPresentation extends Presentation {
  // The node's code and message for a refusal or a failure.
  detail: string | null;
  // The node answered differently from what the rights say.
  mismatch: boolean;
}

export function presentStep(step: ProofStep): StepPresentation {
  const base = presentVerdict(step.outcome);
  const detail = step.failure === null ? null : `${step.failure.code ?? step.failure.reason}: ${step.failure.message}`;
  return { ...base, detail, mismatch: step.expected !== null && step.outcome !== "unknown" && step.outcome !== step.expected };
}

export const BASIS_LABELS: Readonly<Record<GrantBasis, string>> = { direct: "holds it", documented: "included, documented", assumed: "included, assumed" };

export function describeGrant(grant: Grant, name: PartyName): { label: string; basis: string; title: string } {
  return { label: describeRight(grant.right, name), basis: BASIS_LABELS[grant.basis], title: BASIS_NOTES[grant.basis] };
}

// ---------------------------------------------------------------------------------------------
// Forms

export interface CreateUserForm {
  id: string;
  unit: string;
  // Rights as text, comma-separated: "actAs:alice, readAsAnyParty".
  rights: string;
  primaryParty: string;
}

export type FormProblems<Form> = Partial<Record<keyof Form, string>>;

export function checkCreateUserForm(form: CreateUserForm): {
  problems: FormProblems<CreateUserForm>;
  request: CreateUserRequest | null;
  rights: RightRequest[];
} {
  const problems: FormProblems<CreateUserForm> = {};
  const id = form.id.trim();
  if (id === "") problems.id = "Give a user id";
  else if (!USER_ID.test(id)) problems.id = `A user id is ${USER_ID_RULE}`;
  if (form.unit === "") problems.unit = "Choose a validator";
  const rights: RightRequest[] = [];
  for (const text of listOf(form.rights)) {
    const parsed = parseRight(text);
    if (parsed.ok) rights.push(parsed.right);
    else problems.rights ??= parsed.error;
  }
  if (Object.keys(problems).length > 0) return { problems, request: null, rights };
  const request: CreateUserRequest = { id, on: form.unit };
  if (rights.length > 0) request.rights = rights.map(formatRight);
  if (form.primaryParty.trim() !== "") request.primaryParty = form.primaryParty.trim();
  return { problems, request, rights };
}

export function describeCreation(form: CreateUserForm, rights: readonly RightRequest[], name: PartyName): string {
  const user = form.id.trim() === "" ? "the user" : form.id.trim();
  const unit = form.unit === "" ? "the validator" : form.unit;
  if (rights.length === 0)
    return `Creates ${user} on ${unit} with no rights, so every read and submission it makes will be refused. Nothing is written into the spec.`;
  return `Creates ${user} on ${unit}, able to ${rights.map((right) => describeAbility(right, name)).join("; ")}. If it exists, only the rights it lacks are granted. Nothing is written into the spec.`;
}

export interface GrantForm {
  kind: RightKind;
  // An alias or a party id, for party rights.
  party: string;
}

// The right a grant form names, and what granting it changes for the user. An alias of one of the
// validator's parties is resolved to its id here, so the statement can compare it with the user's
// rights; any other alias is sent as it is, and the server resolves it.
export function grantPreview(
  user: UserView,
  form: GrantForm,
  parties: readonly PartyRef[],
  name: PartyName,
): { right: RightRequest | null; error: string | null; statement: string[] } {
  const typed = form.party.trim();
  const party = parties.find((candidate) => candidate.alias === typed)?.id ?? typed;
  const parsed = parseRight(form.kind, isPartyRightKind(form.kind) ? party : undefined);
  if (!parsed.ok) return { right: null, error: isPartyRightKind(form.kind) && typed === "" ? "Choose a party" : parsed.error, statement: [] };
  const current = user.rights.map((view) => view.right);
  const asLedger: LedgerRight = parsed.right;
  return { right: parsed.right, error: null, statement: grantStatement(user.id, user.unit, current, [asLedger], name) };
}

export interface TryForm {
  unit: string;
  user: string;
  ability: RightKind;
  party: string;
  prove: boolean;
}

export function checkTryForm(form: TryForm): { problems: FormProblems<TryForm>; request: CheckRequest | null } {
  const problems: FormProblems<TryForm> = {};
  if (form.unit === "") problems.unit = "Choose a validator";
  const user = form.user.trim();
  if (user === "") problems.user = "Choose or type a user";
  else if (!USER_ID.test(user)) problems.user = `A user id is ${USER_ID_RULE}`;
  if (isPartyRightKind(form.ability) && form.party.trim() === "") problems.party = "Choose a party";
  if (Object.keys(problems).length > 0) return { problems, request: null };
  const request: CheckRequest = { user, on: form.unit, ability: form.ability, prove: form.prove };
  if (isPartyRightKind(form.ability)) request.party = form.party.trim();
  return { problems, request };
}

export function describeQuestion(form: TryForm, name: PartyName): string {
  const user = form.user.trim() === "" ? "the user" : form.user.trim();
  const party = form.party.trim();
  const ability: RightRequest = isPartyRightKind(form.ability) ? { kind: form.ability, party: party === "" ? "the party" : party } : { kind: form.ability };
  const unit = form.unit === "" ? "the validator" : form.unit;
  const asks = `Asks whether ${user} can ${describeAbility(ability, name)} on ${unit}, from its rights.`;
  return form.prove ? `${asks} Then reads the ledger once with ${user}'s own token, which changes nothing.` : asks;
}

// A link to the "try as user" panel with its form filled in.
export function tryLink(base: string, fields: Partial<Omit<TryForm, "prove">>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) if (typeof value === "string" && value !== "") params.set(key, value);
  const query = params.toString();
  return `${base}/try${query === "" ? "" : `?${query}`}`;
}

// What a link filled in, for the form's first state.
export function tryFormFromSearch(search: string, fallbackUnit: string): TryForm {
  const params = new URLSearchParams(search);
  const ability = params.get("ability") ?? "";
  return {
    unit: params.get("unit") ?? fallbackUnit,
    user: params.get("user") ?? "",
    ability: (RIGHT_KINDS as readonly string[]).includes(ability) ? (ability as RightKind) : "actAs",
    party: params.get("party") ?? "",
    prove: params.get("prove") !== "false",
  };
}

// ---------------------------------------------------------------------------------------------
// The party view

export function filterParties(parties: readonly PartyAccess[], filter: { text: string; unit: string }): PartyAccess[] {
  const text = filter.text.trim().toLowerCase();
  return parties.filter((party) => {
    if (filter.unit !== "" && !party.hostedOn.includes(filter.unit)) return false;
    if (text === "") return true;
    return party.id.toLowerCase().includes(text) || (party.alias ?? "").toLowerCase().includes(text);
  });
}

// One line about a party: how many users can act or read as it, and where that is unknown.
export function accessSummary(party: PartyAccess): string {
  const ok = party.units.filter((unit): unit is Extract<UnitAccess, { status: "ok" }> => unit.status === "ok");
  const acting = new Set(ok.flatMap((unit) => unit.users.filter((user) => user.actAs.length > 0).map((user) => `${unit.unit}/${user.user}`)));
  const reading = new Set(ok.flatMap((unit) => unit.users.filter((user) => user.readAs.length > 0).map((user) => `${unit.unit}/${user.user}`)));
  const count = (n: number, what: string) => `${n} ${n === 1 ? "user" : "users"} can ${what}`;
  const unknown = party.units.filter((unit) => unit.status === "unknown").map((unit) => unit.unit);
  const summary = `${count(acting.size, "act")} and ${count(reading.size, "read")}`;
  return unknown.length > 0 ? `${summary}. Access on ${unknown.join(", ")} is unknown` : summary;
}

// How one user may use a party, as short phrases: "act (holds it)", "read (included, assumed)".
export function accessPhrases(user: UserAccess): { what: "act" | "read" | "execute"; grants: Grant[] }[] {
  return [
    { what: "act" as const, grants: user.actAs },
    { what: "read" as const, grants: user.readAs },
    { what: "execute" as const, grants: user.executeAs },
  ].filter((entry) => entry.grants.length > 0);
}

// One row of a party's table, grouped by validator: a user with access, a validator none of whose
// users has any, or a validator that could not be read. `first` marks the row that names the
// validator. An unknown validator is never shown as one where nobody has access.
export type AccessRow =
  | { key: string; unit: string; first: boolean; hosted: boolean; kind: "user"; user: UserAccess }
  | { key: string; unit: string; first: true; hosted: boolean; kind: "none" }
  | { key: string; unit: string; first: true; kind: "unknown"; reason: string };

export function accessRows(party: PartyAccess): AccessRow[] {
  return party.units.flatMap((unit): AccessRow[] => {
    if (unit.status === "unknown") return [{ key: `${unit.unit}/?`, unit: unit.unit, first: true, kind: "unknown", reason: unit.reason }];
    if (unit.users.length === 0) return [{ key: `${unit.unit}/-`, unit: unit.unit, first: true, hosted: unit.hosted, kind: "none" }];
    return unit.users.map((user, i): AccessRow => ({
      key: `${unit.unit}/${user.user}`,
      unit: unit.unit,
      first: i === 0,
      hosted: unit.hosted,
      kind: "user",
      user,
    }));
  });
}
