// Deleting a user. Probe, act, probe: read the user and its rights, delete it, and read the users
// again. Deleting removes every access its token had, so without `confirm` it changes nothing and
// answers with what would stop working. Sandtable's own users and the validator's wallet user
// are never deleted from here.

import type { LedgerApi, LedgerRight, ServerContext } from "@sandtable/model";
import { flagOf, type DeleteUserRequest } from "../shared/requests.ts";
import { PERMISSIONS_TOPICS } from "../shared/routes.ts";
import { deleteStatement } from "../shared/statements.ts";
import type { DeleteUserResponse } from "../shared/types.ts";
import { adminLedger, notDeletableReason, requireValidator } from "./context.ts";
import { asAdmin, invalid, isUserNotFound, routeErrorOf } from "./errors.ts";
import { partyNamer } from "./parties.ts";
import { seedUserOf } from "./users.ts";

// The user's rights, or null when the node says it does not exist.
async function rightsOrNull(ledger: LedgerApi, unit: string, user: string): Promise<LedgerRight[] | null> {
  try {
    return await ledger.rights(user);
  } catch (error) {
    if (isUserNotFound(error)) return null;
    throw routeErrorOf(error, `reading the rights of ${user} on ${unit}`);
  }
}

async function listed(ledger: LedgerApi, unit: string, user: string): Promise<{ id: string; primaryParty: string | null } | undefined> {
  const users = await asAdmin(`reading the users of ${unit}`, () => ledger.users());
  return users.find((candidate) => candidate.id === user);
}

export async function deleteUser(body: DeleteUserRequest, ctx: ServerContext): Promise<DeleteUserResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const refused = notDeletableReason(body.user, body.on);
  if (refused !== null) throw invalid(`"${body.user}" is not deleted here. ${refused}`);
  const ledger = adminLedger(ctx, body.on);
  const inSpec = seedUserOf(spec, body.on, body.user) !== undefined;
  const base = { unit: body.on, user: body.user, inSpec };

  const found = await listed(ledger, body.on, body.user);
  const rights = found === undefined ? null : await rightsOrNull(ledger, body.on, body.user);
  if (found === undefined || rights === null) {
    const statement = [`${body.on} has no user "${body.user}". Nothing to delete.`];
    return { ...base, applied: false, existed: false, rights: [], stopsWorking: [], statement };
  }

  const { stopsWorking, statement } = deleteStatement(body.user, body.on, rights, { name: partyNamer(state), primaryParty: found.primaryParty, inSpec });
  if (!flagOf(body.confirm, false)) {
    return { ...base, applied: false, existed: true, rights, stopsWorking, statement: [...statement, "Nothing was deleted yet. Confirm to delete."] };
  }

  try {
    await ledger.deleteUser(body.user);
  } catch (error) {
    // Deleted meanwhile: what was asked for is done.
    if (!isUserNotFound(error)) throw routeErrorOf(error, `deleting the user ${body.user} on ${body.on}`);
  }
  if ((await listed(ledger, body.on, body.user)) !== undefined) statement.push(`${body.on} still lists ${body.user}. Read the users again to see.`);
  ctx.events.publish(PERMISSIONS_TOPICS.users, { unit: body.on, userId: body.user });
  ctx.log(`permissions: deleted user ${body.user} on ${body.on}`);
  return { ...base, applied: true, existed: true, rights, stopsWorking, statement };
}
