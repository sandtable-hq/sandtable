// Ledger users and their rights. Creating a user writes nothing into the spec. A user is "in the
// spec" when the spec's seed declares its id on its validator. Rights management in full, with
// revoking, belongs to the permissions feature (M3). This covers what seeding needs.

import { SANDTABLE_USERS, type LedgerRight, type NetworkSpec, type ServerContext, type SpecRight } from "@sandtable/model";
import { listOf, type CreateUserRequest } from "../shared/requests.ts";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import type { CreateUserResponse, PartyRow, UnitUsers, UserListResponse, UserRow } from "../shared/types.ts";
import { adminLedger, requireValidator, validatorsOf } from "./context.ts";
import { invalid, unknownReason } from "./errors.ts";
import { localParties, partyRow, resolveParties } from "./parties.ts";

export type SpecRightsResult = { ok: true; rights: SpecRight[]; partiesToAdopt: PartyRow[] } | { ok: false; reason: string };

// A user's rights as the spec writes them: party rights name aliases of parties on the same
// validator. A party that is not in the spec yet but can be added is returned in partiesToAdopt.
export function specRightsOf(rights: readonly LedgerRight[], unit: string, parties: ReadonlyMap<string, PartyRow>): SpecRightsResult {
  const out: SpecRight[] = [];
  const partiesToAdopt = new Map<string, PartyRow>();
  for (const right of rights) {
    switch (right.kind) {
      case "actAs":
      case "readAs":
      case "executeAs": {
        const row = parties.get(right.party);
        if (row === undefined) return { ok: false, reason: `A right names ${right.party}, which is not hosted on ${unit}` };
        if (row.alias === null || (!row.inSpec && !row.adoptable))
          return { ok: false, reason: `A right names ${right.party}, which cannot be added to the spec: ${row.notAdoptable}` };
        if (!row.inSpec) partiesToAdopt.set(row.id, row);
        out.push(right.kind === "actAs" ? { actAs: row.alias } : right.kind === "readAs" ? { readAs: row.alias } : { executeAs: row.alias });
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

export function userRow(
  user: { id: string; primaryParty: string | null },
  rights: LedgerRight[],
  unit: string,
  spec: NetworkSpec,
  parties: ReadonlyMap<string, PartyRow>,
): UserRow {
  const inSpec = spec.seed.users.some((seeded) => seeded.id === user.id && seeded.on === unit);
  const sandtable = SANDTABLE_USERS.includes(user.id);
  let notAdoptable: string | null = null;
  if (inSpec) notAdoptable = "It is in the spec";
  else if (sandtable) notAdoptable = "Sandtable creates this user for itself";
  else {
    const converted = specRightsOf(rights, unit, parties);
    if (!converted.ok) notAdoptable = converted.reason;
  }
  return { id: user.id, unit, primaryParty: user.primaryParty, rights, inSpec, sandtable, adoptable: notAdoptable === null, notAdoptable };
}

// Users, their rights, and the local parties of one validator.
export async function readUnitUsers(ctx: ServerContext, unit: string, spec: NetworkSpec): Promise<{ users: UserRow[]; parties: Map<string, PartyRow> }> {
  const state = await ctx.network.state();
  const ledger = adminLedger(ctx, unit);
  const [users, partyIds] = await Promise.all([ledger.users(), localParties(ledger)]);
  const parties = new Map(partyIds.map((id) => [id, partyRow(unit, id, spec, state)] as const));
  const rows = await Promise.all(users.map(async (user) => userRow(user, await ledger.rights(user.id), unit, spec, parties)));
  return { users: rows.sort((a, b) => a.id.localeCompare(b.id)), parties };
}

export async function listUsers(ctx: ServerContext): Promise<UserListResponse> {
  const spec = await ctx.network.spec();
  const units = await Promise.all(
    validatorsOf(spec).map(async (unit): Promise<UnitUsers> => {
      try {
        return { unit, status: "ok", users: (await readUnitUsers(ctx, unit, spec)).users };
      } catch (error) {
        return { unit, status: "unknown", reason: unknownReason(error) };
      }
    }),
  );
  return { units };
}

function sameRight(a: LedgerRight, b: LedgerRight): boolean {
  return a.kind === b.kind && ("party" in a ? a.party : null) === ("party" in b ? b.party : null);
}

export async function createUser(body: CreateUserRequest, ctx: ServerContext): Promise<CreateUserResponse> {
  const spec = await ctx.network.spec();
  requireValidator(spec, body.on);
  if (SANDTABLE_USERS.includes(body.id)) throw invalid(`"${body.id}" is a user Sandtable creates for itself`);
  const ledger = adminLedger(ctx, body.on);
  const actAs = await resolveParties(listOf(body.actAs), body.on, ctx, ledger);
  const readAs = await resolveParties(listOf(body.readAs), body.on, ctx, ledger);
  const [primaryParty] = body.primaryParty === undefined ? [] : await resolveParties([body.primaryParty], body.on, ctx, ledger);
  const rights: LedgerRight[] = [...actAs.map((party) => ({ kind: "actAs", party }) as const), ...readAs.map((party) => ({ kind: "readAs", party }) as const)];

  // Creating a user that exists reports created: false, which is the probe.
  const { created } = await ledger.createUser(primaryParty === undefined ? { id: body.id, rights } : { id: body.id, primaryParty, rights });
  if (!created) {
    const current = await ledger.rights(body.id);
    const missing = rights.filter((right) => !current.some((has) => sameRight(has, right)));
    if (missing.length > 0) await ledger.grantRights(body.id, missing);
  }

  // Probe again, for what the node holds now.
  const { users } = await readUnitUsers(ctx, body.on, spec);
  const row = users.find((user) => user.id === body.id);
  if (row === undefined) throw new Error(`${body.on} does not list the user ${body.id} after creating it`);
  ctx.events.publish(DEPLOY_TOPICS.users, { unit: body.on, userId: body.id });
  ctx.log(`deploy: ${created ? "created" : "updated"} user ${body.id} on ${body.on}`);
  return { created, user: row };
}
