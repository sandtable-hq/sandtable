// What every permissions handler uses: the validators of the spec, the admin user's Ledger API,
// Sandtable's own users, and reading one validator's users, rights, and local parties.

import { ADMIN_USER, READER_USER, type LedgerApi, type LedgerRight, type NetworkSnapshot, type NetworkSpec, type ServerContext } from "@sandtable/model";
import { invalid, notFound, unknownReason, failureOf } from "./errors.ts";

// Why Sandtable needs each of its own users (model names.ts). Their rights are not revoked here.
export const SANDTABLE_ROLES: Readonly<Record<string, string>> = {
  [ADMIN_USER]:
    "Upstream's participant admin. Sandtable signs every admin call with it: listing and creating users and parties, uploading DARs, and the command form's submissions",
  [READER_USER]: "Reads as any party, for the participant-wide update lists and the privacy view",
};

export function sandtableRole(userId: string): string | null {
  return SANDTABLE_ROLES[userId] ?? null;
}

// Why a user cannot be deleted from here, or null when it can: Sandtable's own users, and the
// validator app's wallet user, which the validator unit names after itself (validator-wallet-users
// in units/validator's configuration).
export function notDeletableReason(userId: string, unit: string): string | null {
  const role = sandtableRole(userId);
  if (role !== null) return `It is a user Sandtable needs. ${role}`;
  if (userId === unit) return `It is the wallet user of ${unit}'s validator app. The validator's wallet signs in as it`;
  return null;
}

export function validatorsOf(spec: NetworkSpec): string[] {
  return spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
}

// Users and rights are managed per validator, as the spec's seed declares them.
export function requireValidator(spec: NetworkSpec, unit: string): void {
  const found = spec.units.find((candidate) => candidate.id === unit);
  if (found === undefined) throw notFound(`"${unit}" is not a unit of network ${spec.name}`);
  if (found.kind !== "validator") throw invalid(`"${unit}" is the ${found.kind} unit. Choose a validator`);
}

// A unit's Ledger API as Sandtable's admin user, which upstream makes an admin on every participant.
export function adminLedger(ctx: ServerContext, unit: string): LedgerApi {
  return ctx.nodes.ledger(unit, { userId: ADMIN_USER });
}

export interface UnitRead {
  unit: string;
  users: { id: string; primaryParty: string | null; rights: LedgerRight[] }[];
  // Party ids local to the unit's participant.
  localParties: string[];
}

export type UnitReadResult = { unit: string; status: "ok"; read: UnitRead } | { unit: string; status: "unknown"; reason: string; code: string | null };

// Every user of the unit with its rights, and its local parties, as the admin user.
export async function readUnit(ctx: ServerContext, unit: string): Promise<UnitRead> {
  const ledger = adminLedger(ctx, unit);
  const [users, parties] = await Promise.all([ledger.users(), ledger.parties()]);
  const withRights = await Promise.all(users.map(async (user) => ({ ...user, rights: await ledger.rights(user.id) })));
  return {
    unit,
    users: withRights.sort((a, b) => a.id.localeCompare(b.id)),
    localParties: parties.filter((party) => party.local).map((party) => party.party),
  };
}

// Statuses in which a unit's participant is not up, so asking it would only wait for a timeout.
const NOT_UP = new Set(["absent", "creating", "removing", "stopped"]);

function notUpReason(snapshot: NetworkSnapshot | null, unit: string): string | null {
  const found = snapshot?.units.find((candidate) => candidate.id === unit);
  if (found === undefined || !NOT_UP.has(found.status)) return null;
  return found.status === "stopped" ? `${unit} is parked, so its participant was not asked` : `${unit} is ${found.status}, so its participant was not asked`;
}

// Reads each unit. A unit that cannot be read is unknown, with the reason: never a unit without users.
export async function readUnits(ctx: ServerContext, units: readonly string[]): Promise<UnitReadResult[]> {
  const snapshot = await ctx.network.snapshot().catch(() => null);
  return Promise.all(
    units.map(async (unit): Promise<UnitReadResult> => {
      const skipped = notUpReason(snapshot, unit);
      if (skipped !== null) return { unit, status: "unknown", reason: skipped, code: null };
      try {
        return { unit, status: "ok", read: await readUnit(ctx, unit) };
      } catch (error) {
        return { unit, status: "unknown", reason: unknownReason(error), code: failureOf(error).code };
      }
    }),
  );
}
