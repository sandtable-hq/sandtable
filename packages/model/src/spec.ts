// The network spec, `sandtable.json` (PLAN.md sections 7.1 and 10.1): what exists. The developer
// edits it by hand or through the UI and CLI, and commits it. Run intent, resolved identities, and
// secrets are not here: they are state (state.ts).
//
// Frozen for M1 and M2: an `sv` unit, `validator` units, the shared layout, and a seed of parties,
// users, and DARs. Synchronizer units (M4), the isolated layout, and seed scripts (M3) extend it
// through a reviewed change to this file. Phase A2 added `apps` and `guide`, both optional.

import { z } from "zod";
import {
  APP_ID,
  APP_ID_RULE,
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

export const SeedPartySchema = z.strictObject({
  alias,
  // The validator that hosts it.
  on: unitId,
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

export const SeedDarSchema = z.strictObject({
  // Relative to the spec file. The lock records its checksum.
  path: z.string().min(1),
  on: z.array(unitId).min(1),
});

// A path inside the spec's folder, written relative to it with forward slashes: "ui/dist",
// "GUIDE.md". Not absolute, and never through "..", so everything an example brings is in its folder.
export const RELATIVE_PATH_RULE = "a path inside the spec's folder, relative to it, with forward slashes and no .. segment";
export function isRelativeInside(path: string): boolean {
  if (path === "" || path.includes("\\") || path.includes("\0") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  return path.split("/").every((segment) => segment !== "..");
}
const relativePath = z
  .string()
  .min(1)
  .refine(isRelativeInside, { error: `use ${RELATIVE_PATH_RULE}` });

// An app (PLAN.md section 18, phase A2): a UI as static files that Sandtable serves on its own
// loopback port, the app gateway, with its ledger calls proxied to the validators it names, acting as
// the users it declares. The UI never holds a token.
export const AppSpecSchema = z.strictObject({
  id: z.string().regex(APP_ID, { error: `an app id is ${APP_ID_RULE}` }),
  // Shown in Sandtable. Defaults to the id.
  title: z.string().min(1).max(80).optional(),
  ui: z.strictObject({
    // The folder of static files, relative to the spec. It must hold index.html.
    dir: relativePath,
  }),
  // The validators whose JSON Ledger API the app reaches, by unit id.
  on: z.array(unitId).min(1),
  // The ledger users the app may act as. Each is seeded (seed.users) on at least one unit in `on`.
  users: z.array(userId),
});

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
  // Optional and without defaults, so a spec that does not use them parses, and hashes, as before.
  apps: z.array(AppSpecSchema).optional(),
  // The example's walkthrough, a Markdown file relative to the spec.
  guide: relativePath.optional(),
});

export type SvUnitSpec = z.infer<typeof SvUnitSpecSchema>;
export type ValidatorUnitSpec = z.infer<typeof ValidatorUnitSpecSchema>;
export type UnitSpec = z.infer<typeof UnitSpecSchema>;
export type SpecRight = z.infer<typeof SpecRightSchema>;
export type SeedParty = z.infer<typeof SeedPartySchema>;
export type SeedUser = z.infer<typeof SeedUserSchema>;
export type SeedDar = z.infer<typeof SeedDarSchema>;
export type AppSpec = z.infer<typeof AppSpecSchema>;
// After parsing: defaults filled in.
export type NetworkSpec = z.infer<typeof NetworkSpecShape>;
// As written in the file: defaults may be left out.
export type NetworkSpecInput = z.input<typeof NetworkSpecShape>;

export interface Problem {
  // Dotted path into the spec, such as "units.2.id". Empty for the whole spec.
  path: string;
  message: string;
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
  // Apps' gateways share one block of their own (appBlockCount).
  const lastPort = portBase + PORT_BLOCK_SIZE * (spec.units.length + appBlockCount(spec));
  if (lastPort > EPHEMERAL_PORT_START) add(["runtime", "portBase"], `port blocks up to ${lastPort} reach the ephemeral port range at ${EPHEMERAL_PORT_START}`);

  const aliases = new Map<string, { index: number; on: string }>();
  spec.seed.parties.forEach((party, index) => {
    // The first declaration wins, so later checks compare against it.
    if (aliases.has(party.alias)) add(["seed", "parties", index, "alias"], `alias "${party.alias}" is declared twice`);
    else aliases.set(party.alias, { index, on: party.on });
    if (!validators.has(party.on)) add(["seed", "parties", index, "on"], `"${party.on}" is not a validator in this spec`);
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
    user.rights.forEach((right, position) => {
      const named = "actAs" in right ? right.actAs : "readAs" in right ? right.readAs : "executeAs" in right ? right.executeAs : undefined;
      if (named === undefined) return;
      const party = aliases.get(named);
      if (party === undefined) add(["seed", "users", index, "rights", position], `no party has the alias "${named}"`);
      else if (party.on !== user.on) add(["seed", "users", index, "rights", position], `"${named}" is hosted on ${party.on}, not on ${user.on}`);
    });
    if (user.primaryParty !== undefined) {
      const party = aliases.get(user.primaryParty);
      if (party === undefined) add(["seed", "users", index, "primaryParty"], `no party has the alias "${user.primaryParty}"`);
      else if (party.on !== user.on) add(["seed", "users", index, "primaryParty"], `"${user.primaryParty}" is hosted on ${party.on}, not on ${user.on}`);
    }
  });

  spec.seed.dars.forEach((dar, index) => {
    dar.on.forEach((target, position) => {
      if (!validators.has(target)) add(["seed", "dars", index, "on", position], `"${target}" is not a validator in this spec`);
    });
  });

  const appIds = new Map<string, number>();
  (spec.apps ?? []).forEach((app, index) => {
    const earlier = appIds.get(app.id);
    if (earlier !== undefined) add(["apps", index, "id"], `app id "${app.id}" is also used by apps.${earlier}`);
    else appIds.set(app.id, index);
    const on = new Set<string>();
    app.on.forEach((target, position) => {
      if (on.has(target)) add(["apps", index, "on", position], `"${target}" is named twice`);
      on.add(target);
      if (!validators.has(target)) add(["apps", index, "on", position], `"${target}" is not a validator in this spec`);
    });
    const declared = new Set<string>();
    app.users.forEach((user, position) => {
      if (declared.has(user)) add(["apps", index, "users", position], `user "${user}" is named twice`);
      declared.add(user);
      if (!spec.seed.users.some((seeded) => seeded.id === user && on.has(seeded.on)))
        add(["apps", index, "users", position], `"${user}" is not seeded (seed.users) on any of the app's units: ${app.on.join(", ")}`);
    });
  });

  return problems;
}

// The port blocks the apps' gateways take after the units' blocks: one for every app, when there is
// any (PORT_BLOCK_SIZE gateways fit in it).
export function appBlockCount(spec: Pick<NetworkSpec, "apps">): number {
  return (spec.apps ?? []).length > 0 ? 1 : 0;
}

// The spec's apps, or none.
export function appsOf(spec: Pick<NetworkSpec, "apps">): AppSpec[] {
  return spec.apps ?? [];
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
  return { ok: false, problems: result.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })) };
}

// The synchronizers a validator is linked to: its `connects`, or the sv unit.
export function linksOf(spec: NetworkSpec, validator: ValidatorUnitSpec): string[] {
  if (validator.connects !== undefined) return validator.connects;
  return spec.units.filter((unit) => unit.kind === "sv").map((unit) => unit.id);
}
