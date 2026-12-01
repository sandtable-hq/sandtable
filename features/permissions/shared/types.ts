// What the permissions routes answer. Our own shapes on top of the model's LedgerRight. Every list is
// read per validator, and a validator that could not be read is reported as unknown with the reason,
// never as one without users (PLAN.md section 2, principle 5). A refusal from a node is reported as
// denied with the node's error code, never as an empty answer.

import type { LedgerRight, NetworkChange, NodeError, Plan, SpecRight } from "@sandtable/model";
import type { Grant, RevokeEffect } from "./rights.ts";

export type NodeErrorReason = NodeError["reason"];

// A party as screens name it: its id and, when it has one on the validator, its alias.
export interface PartyRef {
  id: string;
  alias: string | null;
}

// ---------------------------------------------------------------------------------------------
// Users and their rights

export interface RightView {
  right: LedgerRight;
  // For a party right, the party's alias on this validator, when it has one.
  alias: string | null;
  // The spec's entry for the user declares this right.
  inSpec: boolean;
}

// A right the spec's entry for the user declares and the node does not report: not applied yet, or
// revoked since.
export interface SpecOnlyRight {
  // As the spec writes it, such as { actAs: "alice" }.
  spec: SpecRight;
  // The right with the alias resolved on this validator. Null when the alias names no party there yet.
  right: LedgerRight | null;
}

export interface UserView {
  id: string;
  unit: string;
  primaryParty: PartyRef | null;
  rights: RightView[];
  specOnly: SpecOnlyRight[];
  // The spec's seed declares the user on this validator.
  inSpec: boolean;
  // For a user Sandtable creates for itself, why it needs it. Its rights are not revoked here.
  sandtable: string | null;
  // Whether "add to spec" can take the user, and why not.
  adoptable: boolean;
  notAdoptable: string | null;
  // Whether the user can be deleted from here, and why not: Sandtable's own users and the
  // validator's wallet user are not.
  deletable: boolean;
  notDeletable: string | null;
}

export type UnitUsersView =
  | {
      unit: string;
      status: "ok";
      users: UserView[];
      // Users the spec declares on this validator that the node does not have.
      missing: string[];
      // Local parties of the validator, for choosing a party in a form.
      parties: PartyRef[];
    }
  // Nothing is said about the validator's users: it could not be read.
  | { unit: string; status: "unknown"; reason: string; code: string | null };

export interface UsersResponse {
  units: UnitUsersView[];
}

export interface CreateUserResponse {
  unit: string;
  // False when the user existed. The rights it lacked were granted.
  created: boolean;
  granted: LedgerRight[];
  user: UserView;
  statement: string[];
}

export interface GrantResponse {
  unit: string;
  user: string;
  // Rights granted by this call.
  granted: LedgerRight[];
  // Rights asked for that the user already held.
  alreadyHeld: LedgerRight[];
  // The user's rights afterwards, as the node reports them.
  rights: LedgerRight[];
  statement: string[];
}

export interface RevokeResponse {
  unit: string;
  user: string;
  // False for a request without `confirm`: nothing was revoked, and the answer says what would stop working.
  applied: boolean;
  effects: RevokeEffect[];
  // Rights the user held that were revoked, or would be.
  revoked: LedgerRight[];
  // Rights asked for that the user does not hold.
  notHeld: LedgerRight[];
  // The user's rights afterwards, or now for a preview.
  rights: LedgerRight[];
  // What stops working, one sentence each, stated before anything is revoked.
  stopsWorking: string[];
  statement: string[];
}

export interface DeleteUserResponse {
  unit: string;
  user: string;
  // False for a request without `confirm`, and when there was no such user.
  applied: boolean;
  // False when the node has no such user: there is nothing to delete.
  existed: boolean;
  // The rights the user had, which are deleted with it.
  rights: LedgerRight[];
  // The spec's seed declares the user on this validator.
  inSpec: boolean;
  // What stops working, one sentence each, stated before anything is deleted.
  stopsWorking: string[];
  statement: string[];
}

// ---------------------------------------------------------------------------------------------
// Can this user do it?

export type Verdict = "allowed" | "denied" | "unknown";

export interface NodeFailure {
  reason: NodeErrorReason | "error";
  // The node's error code, such as PERMISSION_DENIED or USER_NOT_FOUND.
  code: string | null;
  message: string;
}

// One read made with the user's own token.
export interface ProofStep {
  // What was read, as a phrase: "the ledger end".
  what: string;
  // What the user's rights say the node should answer. Null when they say nothing about it.
  expected: Exclude<Verdict, "unknown"> | null;
  // allowed: the node answered. denied: the node refused the user, with its code. unknown: the node
  // could not be asked or answered something else, such as a timeout.
  outcome: Verdict;
  failure: NodeFailure | null;
}

export interface Proof {
  // What a pass shows, and what it does not.
  covers: string;
  steps: ProofStep[];
  // denied when any step was refused, unknown when any could not tell, allowed otherwise.
  outcome: Verdict;
  // False when the node answered differently from what the rights say, true when it agreed on every
  // step, null when a step could not tell.
  agrees: boolean | null;
}

export interface CheckResponse {
  unit: string;
  user: string;
  // The ability asked about, with its party resolved to an id.
  ability: LedgerRight;
  party: PartyRef | null;
  // The question as a sentence: "Can alice-app submit commands as alice on bank-a?"
  question: string;
  // From the user's rights as the node reports them.
  verdict: Verdict;
  reason: string;
  // The user's rights. Null when they could not be read.
  rights: LedgerRight[] | null;
  // The rights that allow it. Empty when the verdict is not "allowed".
  grantedBy: Grant[];
  // False when the node says the user does not exist. Null when its rights could not be read.
  userExists: boolean | null;
  // Why the rights could not be read, for an unknown verdict.
  failure: NodeFailure | null;
  // A harmless read as the user, when asked for.
  proof: Proof | null;
}

// ---------------------------------------------------------------------------------------------
// Who can act or read as a party

export interface UserAccess {
  user: string;
  // The user is one Sandtable creates for itself.
  sandtable: boolean;
  inSpec: boolean;
  // The rights that let the user submit as, read as, and execute as the party. Empty lists mean it cannot.
  actAs: Grant[];
  readAs: Grant[];
  executeAs: Grant[];
}

export type UnitAccess =
  // Users of the validator with any access to the party. A user not listed has none.
  { unit: string; status: "ok"; hosted: boolean; users: UserAccess[] } | { unit: string; status: "unknown"; reason: string };

export interface PartyAccess {
  id: string;
  alias: string | null;
  // Validators whose participant hosts it, among those that were read.
  hostedOn: string[];
  // Whether the spec places its alias on the validator that hosts it.
  inSpec: boolean;
  units: UnitAccess[];
}

export interface PartiesResponse {
  // The party asked about, when one was.
  query: string | null;
  parties: PartyAccess[];
  // Validators that could not be read. Parties hosted there may be missing, and their users are unknown.
  unknown: { unit: string; reason: string }[];
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// Adding to the spec

export interface AdoptUserResponse {
  // The changes written into the spec, or that would be with `preview`.
  changes: NetworkChange[];
  // One sentence per change, for the UI and the CLI.
  summary: string[];
  // The plan for the new spec revision. Null for a preview or when nothing changes.
  plan: Plan | null;
}
