// Users and their rights per validator, and creating users. Nothing here writes the spec. A user is
// "in the spec" when the spec's seed declares its id on its validator, and one of its rights when that
// entry lists it, with the alias resolved on the validator.

import {
  SANDTABLE_USERS,
  canonicalJson,
  type LedgerRight,
  type NetworkSpec,
  type NetworkState,
  type SeedUser,
  type ServerContext,
  type SpecRight,
} from "@sandtable/model";
import { rightsOf, type CreateUserRequest } from "../shared/requests.ts";
import { sameRight, uniqueRights, type RightRequest } from "../shared/rights.ts";
import { PERMISSIONS_TOPICS } from "../shared/routes.ts";
import { grantStatement } from "../shared/statements.ts";
import type { CreateUserResponse, RightView, SpecOnlyRight, UnitUsersView, UserView, UsersResponse } from "../shared/types.ts";
import { adminLedger, notDeletableReason, readUnit, readUnits, requireValidator, validatorsOf, sandtableRole, type UnitRead } from "./context.ts";
import { PermissionsError, asAdmin, invalid } from "./errors.ts";
import { localPartiesOf, partyNamer, partyRef, partyStanding, resolveAlias, resolveNames, specRightToLedger } from "./parties.ts";

export function seedUserOf(spec: NetworkSpec, unit: string, userId: string): SeedUser | undefined {
  return spec.seed.users.find((user) => user.id === userId && user.on === unit);
}

export type SpecRightsResult = { ok: true; rights: SpecRight[]; partiesToAdopt: { id: string; alias: string }[] } | { ok: false; reason: string };

// A user's rights as the spec writes them: party rights name aliases of parties on the same validator.
// A party that is not in the spec yet but can be added is returned in partiesToAdopt.
export function specRightsOf(
  rights: readonly LedgerRight[],
  unit: string,
  spec: NetworkSpec,
  state: Readonly<NetworkState>,
  localParties: readonly string[],
): SpecRightsResult {
  const out: SpecRight[] = [];
  const partiesToAdopt = new Map<string, { id: string; alias: string }>();
  for (const right of rights) {
    switch (right.kind) {
      case "actAs":
      case "readAs":
      case "executeAs": {
        if (!localParties.includes(right.party))
          return {
            ok: false,
            reason: `A right names ${right.party}, which is not hosted on ${unit}. The spec's rights name parties of the user's own validator`,
          };
        const standing = partyStanding(unit, right.party, spec, state, localParties);
        if (standing.alias === null || (!standing.inSpec && !standing.adoptable))
          return { ok: false, reason: `A right names ${right.party}, which cannot be added to the spec: ${standing.notAdoptable}` };
        if (!standing.inSpec) partiesToAdopt.set(standing.id, { id: standing.id, alias: standing.alias });
        out.push(right.kind === "actAs" ? { actAs: standing.alias } : right.kind === "readAs" ? { readAs: standing.alias } : { executeAs: standing.alias });
        break;
      }
      case "actAsAnyParty":
        out.push({ actAsAnyParty: true });
        break;
      case "readAsAnyParty":
        out.push({ readAsAnyParty: true });
        break;
      case "executeAsAnyParty":
        out.push({ executeAsAnyParty: true });
        break;
      case "participantAdmin":
        out.push({ participantAdmin: true });
        break;
      case "identityProviderAdmin":
        return { ok: false, reason: "It is an identity provider admin, which the spec cannot express" };
    }
  }
  return { ok: true, rights: out, partiesToAdopt: [...partiesToAdopt.values()] };
}

export type UserAdoption =
  | { ok: false; reason: string }
  | {
      ok: true;
      // The seed's entry for the user, when it has one: the change then merges into it.
      seeded: SeedUser | undefined;
      // Rights the entry does not list yet, as the spec writes them.
      rights: SpecRight[];
      // The primary party's alias, when the entry should get it.
      primaryParty: string | undefined;
      partiesToAdopt: { id: string; alias: string }[];
      // Why the user's primary party is not recorded, when it has one the spec cannot express.
      primaryNote: string | null;
      // Nothing to add: the entry has every right and the primary party already.
      nothing: boolean;
    };

// What "add to spec" would write for a user: a new seed entry, or what an existing entry lacks.
export function adoptionOf(
  user: { id: string; primaryParty: string | null; rights: readonly LedgerRight[] },
  unit: string,
  spec: NetworkSpec,
  state: Readonly<NetworkState>,
  localParties: readonly string[],
): UserAdoption {
  if (sandtableRole(user.id) !== null) return { ok: false, reason: "Sandtable creates this user for itself" };
  const converted = specRightsOf(user.rights, unit, spec, state, localParties);
  if (!converted.ok) return converted;
  const seeded = seedUserOf(spec, unit, user.id);
  const listed = new Set((seeded?.rights ?? []).map((right) => canonicalJson(right)));
  const rights = converted.rights.filter((right) => !listed.has(canonicalJson(right)));
  const partiesToAdopt = new Map(converted.partiesToAdopt.map((party) => [party.id, party]));
  let primaryParty: string | undefined;
  let primaryNote: string | null = null;
  if (user.primaryParty !== null) {
    const standing = localParties.includes(user.primaryParty) ? partyStanding(unit, user.primaryParty, spec, state, localParties) : null;
    if (standing === null) primaryNote = `${user.primaryParty} is not hosted on ${unit}`;
    else if (standing.alias === null || (!standing.inSpec && !standing.adoptable)) primaryNote = standing.notAdoptable ?? "it cannot be added to the spec";
    else {
      if (standing.alias !== seeded?.primaryParty) primaryParty = standing.alias;
      if (!standing.inSpec) partiesToAdopt.set(standing.id, { id: standing.id, alias: standing.alias });
    }
  }
  // Only the parties the added rights or primary party name.
  const named = new Set([...rights.flatMap((right) => Object.values(right).filter((value): value is string => typeof value === "string")), primaryParty]);
  const parties = [...partiesToAdopt.values()].filter((party) => named.has(party.alias));
  const nothing = seeded !== undefined && rights.length === 0 && primaryParty === undefined;
  return { ok: true, seeded, rights, primaryParty, partiesToAdopt: parties, primaryNote, nothing };
}

// One user of a unit, against the spec and state.
export function userView(
  user: UnitRead["users"][number],
  unit: string,
  spec: NetworkSpec,
  state: Readonly<NetworkState>,
  localParties: readonly string[],
): UserView {
  const seeded = seedUserOf(spec, unit, user.id);
  const resolve = (alias: string): string | null => resolveAlias(alias, unit, state, localParties);
  const declared = (seeded?.rights ?? []).map((spec) => ({ spec, right: specRightToLedger(spec, resolve) }));
  const rights: RightView[] = user.rights.map((right) => ({
    right,
    alias: "party" in right ? partyRef(state, unit, right.party).alias : null,
    inSpec: declared.some((entry) => entry.right !== null && sameRight(entry.right, right)),
  }));
  const specOnly: SpecOnlyRight[] = declared.filter((entry) => entry.right === null || !user.rights.some((has) => sameRight(has, entry.right as LedgerRight)));
  const role = sandtableRole(user.id);
  // A user in the spec can still be adopted when the node has rights or a primary party its entry
  // lacks: the change merges them into the entry.
  const adoption = adoptionOf(user, unit, spec, state, localParties);
  const notAdoptable = !adoption.ok ? adoption.reason : adoption.nothing ? "It is in the spec with every right it has" : null;
  return {
    id: user.id,
    unit,
    primaryParty: user.primaryParty === null ? null : partyRef(state, unit, user.primaryParty),
    rights,
    specOnly,
    inSpec: seeded !== undefined,
    sandtable: role,
    adoptable: notAdoptable === null,
    notAdoptable,
    deletable: notDeletableReason(user.id, unit) === null,
    notDeletable: notDeletableReason(user.id, unit),
  };
}

export function unitUsersView(read: UnitRead, spec: NetworkSpec, state: Readonly<NetworkState>): Extract<UnitUsersView, { status: "ok" }> {
  const users = read.users.map((user) => userView(user, read.unit, spec, state, read.localParties));
  const present = new Set(read.users.map((user) => user.id));
  const missing = spec.seed.users.filter((user) => user.on === read.unit && !present.has(user.id)).map((user) => user.id);
  const parties = read.localParties.map((id) => partyRef(state, read.unit, id)).sort((a, b) => (a.alias ?? a.id).localeCompare(b.alias ?? b.id));
  return { unit: read.unit, status: "ok", users, missing, parties };
}

export async function listUsers(ctx: ServerContext, unit: string | undefined): Promise<UsersResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  if (unit !== undefined && unit !== "") requireValidator(spec, unit);
  const units = unit !== undefined && unit !== "" ? [unit] : validatorsOf(spec);
  const reads = await readUnits(ctx, units);
  return {
    units: reads.map((result): UnitUsersView => (result.status === "ok" ? unitUsersView(result.read, spec, state) : result)),
  };
}

// Party rights resolved on the unit: aliases to party ids.
export async function resolveRights(
  requested: readonly RightRequest[],
  unit: string,
  state: Readonly<NetworkState>,
  local: () => Promise<string[]>,
): Promise<LedgerRight[]> {
  const names = requested.flatMap((right) => ("party" in right ? [right.party] : []));
  const ids = names.length === 0 ? new Map<string, string>() : await resolveNames(names, unit, state, local);
  return uniqueRights(requested.map((right): LedgerRight => ("party" in right ? { kind: right.kind, party: ids.get(right.party) ?? right.party } : right)));
}

// The user as the node reports it now, for answers after a change.
export async function readUserView(ctx: ServerContext, unit: string, userId: string, spec: NetworkSpec, state: Readonly<NetworkState>): Promise<UserView> {
  const read = await asAdmin(`reading the users of ${unit}`, () => readUnit(ctx, unit));
  const user = read.users.find((candidate) => candidate.id === userId);
  if (user === undefined) throw new PermissionsError("internal", `${unit} does not list the user ${userId} after the change. Read the users again to see`);
  return userView(user, unit, spec, state, read.localParties);
}

// Probe, act, probe: creating a user that exists reports created: false, and then only the rights it
// lacks are granted.
export async function createUser(body: CreateUserRequest, ctx: ServerContext): Promise<CreateUserResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  if (SANDTABLE_USERS.includes(body.id)) throw invalid(`"${body.id}" is a user Sandtable creates for itself`);
  const ledger = adminLedger(ctx, body.on);
  const local = () => asAdmin(`reading the parties of ${body.on}`, () => localPartiesOf(ledger));
  const rights = await resolveRights(rightsOf(body.rights), body.on, state, local);
  const primaryParty = body.primaryParty === undefined ? undefined : (await resolveNames([body.primaryParty], body.on, state, local)).get(body.primaryParty);
  const name = partyNamer(state);

  const { created } = await asAdmin(`creating the user ${body.id} on ${body.on}`, () =>
    ledger.createUser(primaryParty === undefined ? { id: body.id, rights } : { id: body.id, primaryParty, rights }),
  );
  let granted = rights;
  let statement = grantStatement(body.id, body.on, [], rights, name);
  if (!created) {
    const current = await asAdmin(`reading the rights of ${body.id} on ${body.on}`, () => ledger.rights(body.id));
    granted = rights.filter((right) => !current.some((has) => sameRight(has, right)));
    if (granted.length > 0) await asAdmin(`granting rights to ${body.id} on ${body.on}`, () => ledger.grantRights(body.id, granted));
    statement = [`${body.id} already existed on ${body.on}.`, ...grantStatement(body.id, body.on, current, rights, name)];
    if (primaryParty !== undefined) statement.push("Its primary party was left as it was: creating a user that exists changes nothing else.");
  } else if (rights.length === 0) {
    statement = [`${body.id} has no rights on ${body.on}: every read and submission it makes will be refused.`, "Nothing is written into the spec."];
  }

  const user = await readUserView(ctx, body.on, body.id, spec, state);
  const missing = rights.filter((right) => !user.rights.some((has) => sameRight(has.right, right)));
  if (missing.length > 0) statement.push(`${body.on} does not report ${missing.length} of the rights yet.`);
  ctx.events.publish(PERMISSIONS_TOPICS.users, { unit: body.on, userId: body.id });
  ctx.log(`permissions: ${created ? "created" : "updated"} user ${body.id} on ${body.on}`);
  return { unit: body.on, created, granted, user, statement };
}
