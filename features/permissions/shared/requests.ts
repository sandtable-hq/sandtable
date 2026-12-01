// Request bodies of the permissions routes. The daemon checks a body with these schemas before the
// handler runs. Bodies are flat so the CLI can fill them from its arguments: a list may be a JSON
// array or one comma-separated string, and a flag a boolean or "true" or "false". Handlers normalize
// with the functions below.

import { z } from "zod";
import { UNIT_ID, UNIT_ID_RULE, USER_ID, USER_ID_RULE } from "@sandtable/model";
import { parseRight, type RightRequest } from "./rights.ts";

const unitId = z.string().regex(UNIT_ID, { error: `a unit id is ${UNIT_ID_RULE}` });
const userId = z.string().regex(USER_ID, { error: `a user id is ${USER_ID_RULE}` });
const list = z.union([z.array(z.string().min(1)).min(1), z.string().min(1)]);
const flag = z.union([z.boolean(), z.enum(["true", "false"])]);

// Rights are written as text, such as "actAs:alice", "readAs:alice::1220…", or "participantAdmin"
// (rights.ts, parseRight). Party rights name an alias or a party id on the validator.
const rights = list.superRefine((value, ctx) => {
  for (const text of listOf(value)) {
    const parsed = parseRight(text);
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.error });
  }
});

export const CreateUserRequestSchema = z.strictObject({
  id: userId,
  on: unitId,
  // An alias or a party id hosted on the validator.
  primaryParty: z.string().min(1).optional(),
  rights: rights.optional(),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const GrantRequestSchema = z.strictObject({
  user: userId,
  on: unitId,
  rights,
});
export type GrantRequest = z.infer<typeof GrantRequestSchema>;

export const RevokeRequestSchema = z.strictObject({
  user: userId,
  on: unitId,
  rights,
  // Without it, nothing is revoked: the answer says what would stop working. Revoking removes access,
  // so it is stated before it runs (AGENTS.md, Correctness).
  confirm: flag.optional(),
});
export type RevokeRequest = z.infer<typeof RevokeRequestSchema>;

export const DeleteUserRequestSchema = z.strictObject({
  user: userId,
  on: unitId,
  // Without it, nothing is deleted: the answer says what would stop working. Deleting a user removes
  // every access its token had, so it is stated before it runs (AGENTS.md, Correctness).
  confirm: flag.optional(),
});
export type DeleteUserRequest = z.infer<typeof DeleteUserRequestSchema>;

export const CheckRequestSchema = z.strictObject({
  user: userId,
  on: unitId,
  // A right, such as "act-as", "readAs:alice", or "participantAdmin". The ability to check is holding it
  // or a right that includes it.
  ability: z.string().min(1),
  // The alias or party id, when `ability` does not name one.
  party: z.string().min(1).optional(),
  // Also try a harmless read as the user, so the node itself answers.
  prove: flag.optional(),
});
export type CheckRequest = z.infer<typeof CheckRequestSchema>;

export const AdoptUserRequestSchema = z.strictObject({
  user: userId,
  on: unitId,
  // Answer with the changes without writing them.
  preview: flag.optional(),
  // The spec revision the caller saw. A different one on disk is a conflict.
  baseRevision: z.string().min(1).optional(),
});
export type AdoptUserRequest = z.infer<typeof AdoptUserRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Normalizing

// A list from a JSON array or a comma-separated string: trimmed, without empty entries or repeats.
export function listOf(value: readonly string[] | string | undefined): string[] {
  if (value === undefined) return [];
  const items = typeof value === "string" ? value.split(",") : value;
  return [...new Set(items.map((item) => item.trim()).filter((item) => item !== ""))];
}

export function flagOf(value: boolean | "true" | "false" | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value === true || value === "true";
}

// The rights a request names. The schema has already checked each one.
export function rightsOf(value: readonly string[] | string | undefined): RightRequest[] {
  return listOf(value).flatMap((text) => {
    const parsed = parseRight(text);
    return parsed.ok ? [parsed.right] : [];
  });
}

// Whether a name is a party id rather than an alias. Party ids are "<hint>::<namespace>".
export function isPartyId(value: string): boolean {
  return value.includes("::");
}

// The part of a party id before "::".
export function hintOf(partyId: string): string {
  const at = partyId.indexOf("::");
  return at === -1 ? partyId : partyId.slice(0, at);
}

// A party id shortened for display: the hint and the start of the namespace.
export function shortParty(partyId: string): string {
  const at = partyId.indexOf("::");
  if (at === -1) return partyId;
  const namespace = partyId.slice(at + 2);
  return namespace.length <= 12 ? partyId : `${partyId.slice(0, at)}::${namespace.slice(0, 8)}…`;
}
