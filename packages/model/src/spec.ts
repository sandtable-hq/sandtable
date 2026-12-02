// The network spec, `sandtable.json` (PLAN.md sections 7.1 and 10.1): what exists. The developer
// edits it by hand or through the UI and CLI, and commits it. Run intent, resolved identities, and
// secrets are not here: they are state (state.ts).
//
// Frozen for M1 and M2: an `sv` unit, `validator` units, the shared layout, and a seed of parties,
// users, and DARs. Synchronizer units (M4), the isolated layout, and seed scripts (M3) extend it
// through a reviewed change to this file. Phase A4 added DARs named by URL with their sha256 (see
// "Files named by URL" below). PLAN.md v6 removed v5's `apps` and `guide`: an app is now a part of
// the network, described by an app spec (spec-v2.ts), and this shape is what the files resolve to.

import { z } from "zod";
import {
  EPHEMERAL_PORT_START,
  MIN_PORT_BASE,
  NETWORK_NAME,
  NETWORK_NAME_RULE,
  PARTY_ALIAS,
  PARTY_ALIAS_RULE,
  PARTY_HINT,
  PORT_BLOCK_SIZE,
  RESERVED_VALIDATOR_IDS,
  UNIT_ID,
  UNIT_ID_RULE,
  USER_ID,
  USER_ID_RULE,
  SANDTABLE_USERS,
  partyHint,
} from "./names.ts";
import { HOSTING_PERMISSIONS, hostingProblems, rightProblem } from "./hosting.ts";

export const SPEC_API_VERSION = "sandtable/v1";
export const DEFAULT_PORT_BASE = 20000;

const unitId = z.string().regex(UNIT_ID, { error: `a unit id is ${UNIT_ID_RULE}` });
const alias = z.string().regex(PARTY_ALIAS, { error: `a party alias is ${PARTY_ALIAS_RULE}` });
const userId = z.string().regex(USER_ID, { error: `a user id is ${USER_ID_RULE}` });

export const SvUnitSpecSchema = z.strictObject({
  id: unitId,
  kind: z.literal("sv"),
});

export const ValidatorUnitSpecSchema = z.strictObject({
  id: unitId,
  kind: z.literal("validator"),
  // Synchronizers the validator is linked to, by unit id. Defaults to the sv unit.
  connects: z.array(unitId).min(1).optional(),
});

export const UnitSpecSchema = z.discriminatedUnion("kind", [SvUnitSpecSchema, ValidatorUnitSpecSchema]);

// A right as the spec writes it: party rights name an alias, not a party id.
export const SpecRightSchema = z.union([
  z.strictObject({ actAs: alias }),
  z.strictObject({ readAs: alias }),
  z.strictObject({ executeAs: alias }),
  z.strictObject({ actAsAnyParty: z.literal(true) }),
  z.strictObject({ readAsAnyParty: z.literal(true) }),
  z.strictObject({ executeAsAnyParty: z.literal(true) }),
  z.strictObject({ participantAdmin: z.literal(true) }),
]);

const hostingPermission = z.enum(HOSTING_PERMISSIONS);

export const SeedPartySchema = z.strictObject({
  alias,
  // The validator that hosts it. It allocates the party, so the party's namespace is its own.
  on: unitId,
  // How `on` hosts it. Defaults to submission (hosting.ts has the rules).
  permission: hostingPermission.optional(),
  // Other validators that host it, each with its permission (PLAN.md milestone B, phase B1).
  alsoOn: z.record(unitId, hostingPermission).optional(),
  // How many hosts with submission or confirmation must confirm for it. Defaults to 1.
  threshold: z.number().int().min(1).optional(),
  // Needed when the validator is linked to more than one synchronizer.
  synchronizer: unitId.optional(),
});

export const SeedUserSchema = z.strictObject({
  id: userId,
  on: unitId,
  rights: z.array(SpecRightSchema),
  // The party the user reads and acts as by default, as an alias hosted on its own validator. The
  // seed sets it when it creates the user, and on a user that exists.
  primaryParty: alias.optional(),
});

// ---------------------------------------------------------------------------------------------
// Files named by URL (PLAN.md section 12, "A spec is code"; phase A4)
//
// A spec names a DAR it does not hold by URL, with its sha256. Sandtable fetches it, checks it
// against its sha256 before it is used, keeps it by checksum, and puts a copy in the project's folder
// under DOWNLOADS_DIR, named by that checksum. Everything that reads the file reads that copy:
// `darFileOf` says where it is.

export const SHA256_HEX = /^[0-9a-f]{64}$/;
export const SHA256_RULE = "the file's sha256, as 64 lowercase hexadecimal digits";

// https anywhere, and http only on this machine, for a server of the author's own while they write.
export const DOWNLOAD_URL_RULE = "an https URL, or an http URL on 127.0.0.1, localhost, or [::1], without a user name or password";
const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "localhost", "[::1]"];

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.includes(hostname.toLowerCase());
}

export function isDownloadUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "" || url.hostname === "") return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isLoopbackHost(url.hostname);
}

// Where the checked copies are, relative to the spec's folder: inside its .sandtable folder, which
// git ignores, in a folder no network's own folder can be called (a network name starts with a
// letter).
export const DOWNLOADS_DIR = ".sandtable/_downloads";

// A DAR, or an app spec (spec-v2.ts) the network spec names by URL.
export type DownloadKind = "dar" | "app-spec";

// The copy of a downloaded file in the project's folder, relative to the spec.
export function downloadedPath(kind: DownloadKind, sha256: string): string {
  return `${DOWNLOADS_DIR}/${sha256}.${kind === "app-spec" ? "app.json" : kind}`;
}

const sha256Field = z.string().regex(SHA256_HEX, { error: `a sha256 is ${SHA256_RULE}` });
const downloadUrl = z
  .string()
  .max(2048)
  .refine(isDownloadUrl, { error: `use ${DOWNLOAD_URL_RULE}` });

// A file named by URL, with the sha256 it must have.
export const DownloadSchema = z.strictObject({ url: downloadUrl, sha256: sha256Field });

const pathOrUrl = (what: string) => ({
  error: (issue: { code?: string; keys?: string[] }) =>
    issue.code === "unrecognized_keys" && (issue.keys?.includes("url") || issue.keys?.includes("path"))
      ? `${what} names its file by path or by url, not both`
      : undefined,
});

// A DAR in the folder. With a sha256, Sandtable checks the file against it before it is used.
export const SeedDarPathSchema = z.strictObject(
  {
    // Relative to the spec file. The lock records its checksum.
    path: z.string().min(1),
    sha256: sha256Field.optional(),
    on: z.array(unitId).min(1),
  },
  pathOrUrl("a DAR"),
);

// A DAR fetched from a URL, checked against its sha256.
export const SeedDarUrlSchema = z.strictObject(
  {
    url: downloadUrl,
    sha256: sha256Field,
    on: z.array(unitId).min(1),
  },
  pathOrUrl("a DAR"),
);

export const SeedDarSchema = z.union([SeedDarPathSchema, SeedDarUrlSchema]);

export const RuntimeSpecSchema = z
  .strictObject({
    layout: z.literal("shared").default("shared"),
    portBase: z.number().int().default(DEFAULT_PORT_BASE),
  })
  .prefault({});

export const SeedSpecSchema = z
  .strictObject({
    parties: z.array(SeedPartySchema).default([]),
    users: z.array(SeedUserSchema).default([]),
    dars: z.array(SeedDarSchema).default([]),
  })
  .prefault({});

export const NetworkSpecShape = z.strictObject({
  apiVersion: z.literal(SPEC_API_VERSION),
  name: z.string().regex(NETWORK_NAME, { error: `a network name is ${NETWORK_NAME_RULE}` }),
  // A stack id, as in stacks/<id>.json.
  stack: z.string().min(1),
  runtime: RuntimeSpecSchema,
  units: z.array(UnitSpecSchema).min(1),
  seed: SeedSpecSchema,
});

export type SvUnitSpec = z.infer<typeof SvUnitSpecSchema>;
export type ValidatorUnitSpec = z.infer<typeof ValidatorUnitSpecSchema>;
export type UnitSpec = z.infer<typeof UnitSpecSchema>;
export type SpecRight = z.infer<typeof SpecRightSchema>;
export type SeedParty = z.infer<typeof SeedPartySchema>;
export type SeedUser = z.infer<typeof SeedUserSchema>;
export type SeedDarPath = z.infer<typeof SeedDarPathSchema>;
export type SeedDarUrl = z.infer<typeof SeedDarUrlSchema>;
export type SeedDar = z.infer<typeof SeedDarSchema>;
export type Download = z.infer<typeof DownloadSchema>;
// After parsing: defaults filled in.
export type NetworkSpec = z.infer<typeof NetworkSpecShape>;
// As written in the file: defaults may be left out.
export type NetworkSpecInput = z.input<typeof NetworkSpecShape>;

export interface Problem {
  // Dotted path into the spec, such as "units.2.id". Empty for the whole spec.
  path: string;
  message: string;
  // The file it is in, when a network is read from more than one (spec-v2.ts): "sandtable.json", or
  // an app spec by its path or URL as the network spec writes it. Absent for a v1 spec.
  file?: string | undefined;
}

// Rules that span fields. Each returns every problem it finds, so a developer sees them all at once.
export function specProblems(spec: NetworkSpec): Problem[] {
  const problems: Problem[] = [];
  const add = (path: (string | number)[], message: string): void => {
    problems.push({ path: path.join("."), message });
  };

  const svUnits = spec.units.filter((unit) => unit.kind === "sv");
  if (svUnits.length !== 1) add(["units"], `there must be exactly one sv unit, found ${svUnits.length}`);
  const hubs = new Set(svUnits.map((unit) => unit.id));
  const validators = new Set(spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id));

  const seenIds = new Map<string, number>();
  const seenHints = new Map<string, string>();
  spec.units.forEach((unit, index) => {
    const earlier = seenIds.get(unit.id);
    if (earlier !== undefined) add(["units", index, "id"], `unit id "${unit.id}" is also used by units.${earlier}`);
    seenIds.set(unit.id, index);
    if (unit.kind !== "validator") return;
    if (RESERVED_VALIDATOR_IDS.includes(unit.id)) add(["units", index, "id"], `"${unit.id}" is a name upstream uses for its own nodes`);
    const hint = partyHint(unit.id);
    if (!PARTY_HINT.test(hint)) add(["units", index, "id"], `"${unit.id}" gives the invalid party hint ${hint}`);
    const clash = seenHints.get(hint);
    if (clash !== undefined && clash !== unit.id)
      add(["units", index, "id"], `"${unit.id}" and "${clash}" differ only by hyphens, which gives them the same party hint`);
    seenHints.set(hint, unit.id);
    for (const [position, target] of (unit.connects ?? []).entries()) {
      if (!hubs.has(target)) add(["units", index, "connects", position], `"${target}" is not a synchronizer in this spec`);
    }
  });

  const { portBase } = spec.runtime;
  if (portBase % PORT_BLOCK_SIZE !== 0 || portBase < MIN_PORT_BASE)
    add(["runtime", "portBase"], `the port base must be a multiple of ${PORT_BLOCK_SIZE}, at least ${MIN_PORT_BASE}`);
  const lastPort = portBase + PORT_BLOCK_SIZE * spec.units.length;
  if (lastPort > EPHEMERAL_PORT_START) add(["runtime", "portBase"], `port blocks up to ${lastPort} reach the ephemeral port range at ${EPHEMERAL_PORT_START}`);

  const aliases = new Map<string, SeedParty>();
  spec.seed.parties.forEach((party, index) => {
    // The first declaration wins, so later checks compare against it.
    if (aliases.has(party.alias)) add(["seed", "parties", index, "alias"], `alias "${party.alias}" is declared twice`);
    else aliases.set(party.alias, party);
    if (!validators.has(party.on)) add(["seed", "parties", index, "on"], `"${party.on}" is not a validator in this spec`);
    for (const host of Object.keys(party.alsoOn ?? {}))
      if (host !== party.on && !validators.has(host)) add(["seed", "parties", index, "alsoOn", host], `"${host}" is not a validator in this spec`);
    for (const problem of hostingProblems(party)) add(["seed", "parties", index, ...problem.field.split(".")], problem.message);
    if (party.synchronizer !== undefined && !hubs.has(party.synchronizer))
      add(["seed", "parties", index, "synchronizer"], `"${party.synchronizer}" is not a synchronizer in this spec`);
  });

  const users = new Set<string>();
  spec.seed.users.forEach((user, index) => {
    const key = `${user.on}/${user.id}`;
    if (users.has(key)) add(["seed", "users", index, "id"], `user "${user.id}" is declared twice on ${user.on}`);
    users.add(key);
    if (SANDTABLE_USERS.includes(user.id)) add(["seed", "users", index, "id"], `"${user.id}" is a user Sandtable creates for itself`);
    if (!validators.has(user.on)) add(["seed", "users", index, "on"], `"${user.on}" is not a validator in this spec`);
    // Acting as a party needs a submission host; reading it, any host.
    const check = (named: string, needs: "act" | "read", path: (string | number)[]): void => {
      const party = aliases.get(named);
      if (party === undefined) add(path, `no party has the alias "${named}"`);
      else {
        const problem = rightProblem(named, party, user.on, needs);
        if (problem !== null) add(path, problem);
      }
    };
    user.rights.forEach((right, position) => {
      const path = ["seed", "users", index, "rights", position];
      if ("actAs" in right) check(right.actAs, "act", path);
      else if ("executeAs" in right) check(right.executeAs, "act", path);
      else if ("readAs" in right) check(right.readAs, "read", path);
    });
    if (user.primaryParty !== undefined) check(user.primaryParty, "read", ["seed", "users", index, "primaryParty"]);
  });

  spec.seed.dars.forEach((dar, index) => {
    dar.on.forEach((target, position) => {
      if (!validators.has(target)) add(["seed", "dars", index, "on", position], `"${target}" is not a validator in this spec`);
    });
  });

  return problems;
}

// ---------------------------------------------------------------------------------------------
// Where the files the spec names are

export function isDarByPath(dar: SeedDar): dar is SeedDarPath {
  return !("url" in dar);
}

// How a DAR is known: its path as the spec writes it, or its URL. Seed keys ("dar:<key>"), the lock's
// `dars`, and the review use it.
export function darKeyOf(dar: SeedDar): string {
  return "url" in dar ? dar.url : dar.path;
}

// The DAR's file, relative to the spec: its path, or the checked copy of its download.
export function darFileOf(dar: SeedDar): string {
  return "url" in dar ? downloadedPath("dar", dar.sha256) : dar.path;
}

// The field of a DAR entry that names its file, for a problem's path: "path" or "url".
export function darFieldOf(dar: SeedDar): "path" | "url" {
  return "url" in dar ? "url" : "path";
}

// One file the spec names by URL.
export interface SpecDownload {
  kind: DownloadKind;
  url: string;
  sha256: string;
  // Where it is named in the spec, dotted: "seed.dars.0".
  at: string;
  // Its checked copy, relative to the spec.
  local: string;
}

// Every file the spec names by URL, in the order the spec names them.
export function downloadsOf(spec: Pick<NetworkSpec, "seed">): SpecDownload[] {
  const found: SpecDownload[] = [];
  spec.seed.dars.forEach((dar, index) => {
    if ("url" in dar) found.push({ kind: "dar", url: dar.url, sha256: dar.sha256, at: `seed.dars.${index}`, local: darFileOf(dar) });
  });
  return found;
}

export const NetworkSpecSchema = NetworkSpecShape.superRefine((spec, ctx) => {
  for (const problem of specProblems(spec)) {
    ctx.addIssue({
      code: "custom",
      message: problem.message,
      path: problem.path === "" ? [] : problem.path.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
    });
  }
});

export type ParseResult<T> = { ok: true; value: T } | { ok: false; problems: Problem[] };

// Reads a spec from parsed JSON. Every problem is reported, with its path.
export function parseSpec(input: unknown): ParseResult<NetworkSpec> {
  const result = NetworkSpecSchema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, problems: result.error.issues.flatMap((issue) => problemsOf(issue, [])) };
}

interface IssueLike {
  code: string;
  path: PropertyKey[];
  message: string;
  errors?: IssueLike[][];
}

// A field with more than one form, such as a DAR by path or by URL, fails as a whole when no form
// fits. The problems reported are those of the form it comes closest to: the one whose own type it
// has, with the fewest problems.
function problemsOf(issue: IssueLike, prefix: PropertyKey[]): Problem[] {
  const path = [...prefix, ...issue.path];
  if (issue.code === "invalid_union" && issue.errors !== undefined && issue.errors.length > 0) {
    const score = (branch: IssueLike[]): number => branch.filter((inner) => inner.path.length === 0).length * 1000 + branch.length;
    const closest = issue.errors.reduce((best, branch) => (score(branch) < score(best) ? branch : best));
    if (closest.length > 0) return closest.flatMap((inner) => problemsOf(inner, path));
  }
  return [{ path: path.map(String).join("."), message: issue.message }];
}

// The synchronizers a validator is linked to: its `connects`, or the sv unit.
export function linksOf(spec: NetworkSpec, validator: ValidatorUnitSpec): string[] {
  if (validator.connects !== undefined) return validator.connects;
  return spec.units.filter((unit) => unit.kind === "sv").map((unit) => unit.id);
}
