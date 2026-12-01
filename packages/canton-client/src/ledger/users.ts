// Ledger API users and their rights. JSON Ledger API, UserManagementService.
//
// A right on the wire is { kind: { <Name>: { value: { party } } } } for the rights about one party,
// and { kind: { <Name>: { value: {} } } } for the others (spike, F19, and the JSON Ledger API
// tutorial on docs.canton.network).

import type { LedgerRight } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { allPages } from "../paging.ts";
import { list, nextPageToken, object, optionalString, parseBody, string, variant } from "../wire.ts";
import { ledgerCall, type LedgerContext } from "./context.ts";

const PARTY_RIGHTS = { actAs: "CanActAs", readAs: "CanReadAs", executeAs: "CanExecuteAs" } as const;
const OTHER_RIGHTS = {
  actAsAnyParty: "CanActAsAnyParty",
  readAsAnyParty: "CanReadAsAnyParty",
  executeAsAnyParty: "CanExecuteAsAnyParty",
  participantAdmin: "ParticipantAdmin",
  identityProviderAdmin: "IdentityProviderAdmin",
} as const;

export function rightToWire(right: LedgerRight): { kind: Record<string, { value: Record<string, string> }> } {
  if ("party" in right) return { kind: { [PARTY_RIGHTS[right.kind]]: { value: { party: right.party } } } };
  return { kind: { [OTHER_RIGHTS[right.kind]]: { value: {} } } };
}

// Null for the "Empty" variant, which grants nothing. An unknown variant is a protocol error: leaving
// it out would under-report what the user may do.
export function rightFromWire(value: unknown, where: string): LedgerRight | null {
  const [name, inner] = variant(object(value, where).kind, where);
  if (name === "Empty") return null;
  for (const [kind, wire] of Object.entries(PARTY_RIGHTS) as [keyof typeof PARTY_RIGHTS, string][]) {
    if (wire === name) return { kind, party: string(object(object(inner, where).value, where), "party", where) };
  }
  for (const [kind, wire] of Object.entries(OTHER_RIGHTS) as [keyof typeof OTHER_RIGHTS, string][]) {
    if (wire === name) return { kind };
  }
  throw protocolError(where, `unknown right "${name}"`);
}

// GET /v2/users[?pageToken=<token>] -> { users: [{ id, primaryParty, ... }], nextPageToken }.
export function users(ctx: LedgerContext): Promise<{ id: string; primaryParty: string | null }[]> {
  return allPages("GET /v2/users", (pageToken) =>
    ledgerCall(
      ctx,
      { method: "GET", path: "/v2/users", query: pageToken === null ? [] : [["pageToken", pageToken]] },
      {
        decode: (response) => {
          const where = response.what;
          const body = object(parseBody(response), where);
          const items = list(body, "users", where).map((entry) => {
            const user = object(entry, where);
            return { id: string(user, "id", where), primaryParty: optionalString(user, "primaryParty", where) };
          });
          return { items, next: nextPageToken(body, "nextPageToken", where) };
        },
      },
    ),
  );
}

// POST /v2/users { user: { id, primaryParty? }, rights } -> { user }. A user that exists answers
// USER_ALREADY_EXISTS, which is reported as `created: false`. Its rights are then left as they are.
export function createUser(ctx: LedgerContext, input: { id: string; primaryParty?: string; rights: LedgerRight[] }): Promise<{ created: boolean }> {
  const user: Record<string, string> = { id: input.id, identityProviderId: "" };
  if (input.primaryParty !== undefined) user.primaryParty = input.primaryParty;
  return ledgerCall<{ created: boolean }>(
    ctx,
    { method: "POST", path: "/v2/users", body: { json: { user, rights: input.rights.map(rightToWire) } } },
    {
      decode: (response) => {
        object(object(parseBody(response), response.what).user, response.what);
        return { created: true };
      },
      recover: (failure) => (failure.code === "USER_ALREADY_EXISTS" ? { value: { created: false } } : null),
    },
  );
}

// DELETE /v2/users/<id> -> {}. Deletes the user and all its rights (the JSON Ledger API reference
// on docs.canton.network, version 3.7). A user that does not exist answers USER_NOT_FOUND, a
// NodeError "not-found".
export function deleteUser(ctx: LedgerContext, userId: string): Promise<void> {
  return ledgerCall(
    ctx,
    { method: "DELETE", path: `/v2/users/${encodeURIComponent(userId)}` },
    {
      decode: (response) => {
        // The body is an empty object. An empty body is accepted too.
        if (response.text.trim() !== "") object(parseBody(response), response.what);
      },
    },
  );
}

// PATCH /v2/users/<id> { user: { id, primaryParty }, updateMask: { paths: ["primary_party"] } }
// -> { user }. The update mask names the one field to change (the JSON Ledger API reference: the
// User message's modifiable fields). The document lists `unknownFields` as required in a FieldMask;
// it is sent empty.
export function setPrimaryParty(ctx: LedgerContext, userId: string, party: string): Promise<void> {
  return ledgerCall(
    ctx,
    {
      method: "PATCH",
      path: `/v2/users/${encodeURIComponent(userId)}`,
      body: {
        json: {
          user: { id: userId, primaryParty: party, identityProviderId: "" },
          updateMask: { paths: ["primary_party"], unknownFields: { fields: {} } },
        },
      },
    },
    {
      decode: (response) => {
        object(object(parseBody(response), response.what).user, response.what);
      },
    },
  );
}

// GET /v2/users/<id>/rights -> { rights: [...] }.
export function rights(ctx: LedgerContext, userId: string): Promise<LedgerRight[]> {
  return ledgerCall(
    ctx,
    { method: "GET", path: `/v2/users/${encodeURIComponent(userId)}/rights` },
    {
      decode: (response) => {
        const where = response.what;
        return list(object(parseBody(response), where), "rights", where)
          .map((entry) => rightFromWire(entry, where))
          .filter((right): right is LedgerRight => right !== null);
      },
    },
  );
}

// POST /v2/users/<id>/rights { userId, rights } grants. Granting a right the user has is not an error.
export function grantRights(ctx: LedgerContext, userId: string, granted: LedgerRight[]): Promise<void> {
  return changeRights(ctx, "POST", userId, granted);
}

// PATCH /v2/users/<id>/rights { userId, rights } revokes. Revoking a right the user lacks is not an error.
export function revokeRights(ctx: LedgerContext, userId: string, revoked: LedgerRight[]): Promise<void> {
  return changeRights(ctx, "PATCH", userId, revoked);
}

function changeRights(ctx: LedgerContext, method: "POST" | "PATCH", userId: string, changed: LedgerRight[]): Promise<void> {
  return ledgerCall(
    ctx,
    {
      method,
      path: `/v2/users/${encodeURIComponent(userId)}/rights`,
      body: { json: { userId, identityProviderId: "", rights: changed.map(rightToWire) } },
    },
    {
      decode: (response) => {
        object(parseBody(response), response.what);
      },
    },
  );
}
