// Request bodies of the deploy routes. The daemon validates a body with these schemas before the
// handler runs. Bodies are flat, so the CLI can fill them from its arguments: lists may be a JSON
// array or one comma-separated string, flags a boolean or "true" or "false", and JSON arguments a
// value or a string that holds one. The handlers normalize with the functions below, so they work
// whether the daemon hands them the parsed or the raw body.

import { z } from "zod";
import { PARTY_ALIAS, PARTY_ALIAS_RULE, UNIT_ID, UNIT_ID_RULE, USER_ID, USER_ID_RULE } from "@sandtable/model";

const unitId = z.string().regex(UNIT_ID, { error: `a unit id is ${UNIT_ID_RULE}` });
const list = z.union([z.array(z.string().min(1)).min(1), z.string().min(1)]);
const flag = z.union([z.boolean(), z.enum(["true", "false"])]);

// A Ledger API command id: a LedgerString, as described in the Ledger API's value.proto.
export const COMMAND_ID = /^[A-Za-z0-9#:\-_/ ]{1,255}$/;

export const UploadDarRequestSchema = z
  .strictObject({
    // Validators to upload to.
    on: list,
    // A file on the daemon's host. Relative paths resolve against the spec file's directory.
    path: z.string().min(1).optional(),
    // Bytes sent by the browser.
    content: z.strictObject({ fileName: z.string().min(1).max(255), base64: z.string().min(1) }).optional(),
    // Vet every package of the DAR on upload. Defaults to true.
    vetAllPackages: flag.optional(),
    synchronizerId: z.string().min(1).optional(),
  })
  .refine((body) => (body.path === undefined) !== (body.content === undefined), { error: "give either path or content, not both" });
export type UploadDarRequest = z.infer<typeof UploadDarRequestSchema>;

export const AllocatePartyRequestSchema = z.strictObject({
  alias: z.string().regex(PARTY_ALIAS, { error: `a party alias is ${PARTY_ALIAS_RULE}` }),
  on: unitId,
  // Needed when the validator is connected to more than one synchronizer.
  synchronizerId: z.string().min(1).optional(),
});
export type AllocatePartyRequest = z.infer<typeof AllocatePartyRequestSchema>;

export const CreateUserRequestSchema = z.strictObject({
  id: z.string().regex(USER_ID, { error: `a user id is ${USER_ID_RULE}` }),
  on: unitId,
  // Aliases or party ids hosted on the validator.
  primaryParty: z.string().min(1).optional(),
  actAs: list.optional(),
  readAs: list.optional(),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const SubmitRequestSchema = z
  .strictObject({
    on: unitId,
    // Aliases or party ids. At least one.
    actAs: list,
    readAs: list.optional(),
    // The user whose token signs the request. Defaults to Sandtable's own user.
    userId: z
      .string()
      .regex(USER_ID, { error: `a user id is ${USER_ID_RULE}` })
      .optional(),
    // "#<package name>:<Module>:<Entity>" or "<package id>:<Module>:<Entity>".
    templateId: z.string().min(1),
    // Set both to exercise a choice. Leave both out to create.
    choice: z.string().min(1).optional(),
    contractId: z.string().min(1).optional(),
    // A JSON object in the JSON Ledger API's encoding of Daml values, or a string that holds one.
    // Left out, it is {}.
    arguments: z.unknown(),
    // Reusing the command id of an earlier submission returns that submission's outcome.
    commandId: z.string().regex(COMMAND_ID, { error: "a command id is 1 to 255 letters, digits, spaces, or #:-_/" }).optional(),
    synchronizerId: z.string().min(1).optional(),
  })
  .refine((body) => (body.choice === undefined) === (body.contractId === undefined), { error: "to exercise a choice, give both choice and contractId" });
export type SubmitRequest = z.infer<typeof SubmitRequestSchema>;

export const ADOPT_KINDS = ["party", "user", "dar"] as const;
export type AdoptKind = (typeof ADOPT_KINDS)[number];

export const AdoptRequestSchema = z.strictObject({
  kind: z.enum(ADOPT_KINDS),
  // For a party: its id or its alias. For a user: its id. For a DAR: its checksum.
  id: z.string().min(1),
  // For a party or a user: the validator. For a DAR: the validators to list in its entry, which
  // default to every validator that has it.
  on: list.optional(),
  // Answer with the changes without writing them.
  preview: flag.optional(),
  // The spec revision the caller saw. A different one on disk is a conflict.
  baseRevision: z.string().min(1).optional(),
});
export type AdoptRequest = z.infer<typeof AdoptRequestSchema>;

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

export type JsonObjectResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

// Daml record arguments: a JSON object, or text holding one. Create arguments and choice arguments
// are always records, so anything else is a mistake worth reporting before the node sees it.
export function jsonObjectOf(value: unknown): JsonObjectResult {
  if (value === undefined || value === null) return { ok: true, value: {} };
  if (typeof value === "string") {
    if (value.trim() === "") return { ok: true, value: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch (error) {
      return { ok: false, error: `the arguments are not JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    return parsed === null ? { ok: false, error: "the arguments must be a JSON object, the fields of a Daml record, not null" } : objectOf(parsed);
  }
  return objectOf(value);
}

function objectOf(value: unknown): JsonObjectResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: `the arguments must be a JSON object, the fields of a Daml record, not ${Array.isArray(value) ? "an array" : typeof value}` };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

// A template or interface id as the JSON Ledger API takes it: three parts separated by colons. The
// first is "#" and a package name, or a package id. The package-id form is deprecated upstream.
export const TEMPLATE_ID = /^(#[A-Za-z0-9._-]+|[0-9a-f]{64}):[A-Za-z_][A-Za-z0-9_.]*:[A-Za-z_][A-Za-z0-9_.]*$/;

export function templateIdProblem(templateId: string): string | null {
  const trimmed = templateId.trim();
  if (trimmed === "") return "give a template id";
  if (!TEMPLATE_ID.test(trimmed)) return 'a template id is "#<package name>:<Module>:<Template>", or a package id instead of "#<package name>"';
  return null;
}

// Whether a string is a party id rather than an alias. Party ids are "<hint>::<namespace>".
export function isPartyId(value: string): boolean {
  return value.includes("::");
}

// The part of a party id before "::".
export function hintOf(partyId: string): string {
  const at = partyId.indexOf("::");
  return at === -1 ? partyId : partyId.slice(0, at);
}

// The hint Sandtable allocates a party with: its alias. Aliases are a subset of what Canton
// accepts in a hint, so the hint is the alias unchanged, and a seeded party and one allocated here
// find each other by it.
export function hintForAlias(alias: string): string {
  return alias;
}

export function isAlias(value: string): boolean {
  return PARTY_ALIAS.test(value);
}

export function isUnitId(value: string): boolean {
  return UNIT_ID.test(value);
}
