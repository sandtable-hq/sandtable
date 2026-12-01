// Granting and revoking rights. Each is probe, act, probe: read the user's rights, change only what
// differs, and read them again. Revoking removes access, so without `confirm` it changes nothing and
// answers with what would stop working. Sandtable's own users are never revoked from here.

import { SANDTABLE_USERS, type LedgerApi, type LedgerRight, type ServerContext } from "@sandtable/model";
import { flagOf, rightsOf, type GrantRequest, type RevokeRequest } from "../shared/requests.ts";
import { describeRight, revokeEffects, sameRight } from "../shared/rights.ts";
import { PERMISSIONS_TOPICS } from "../shared/routes.ts";
import { grantStatement, revokeStatement } from "../shared/statements.ts";
import type { GrantResponse, RevokeResponse } from "../shared/types.ts";
import { adminLedger, requireValidator, sandtableRole } from "./context.ts";
import { asAdmin, invalid, isUserNotFound, notFound, routeErrorOf } from "./errors.ts";
import { localPartiesOf, partyNamer, resolveAlias, specRightToLedger } from "./parties.ts";
import { resolveRights, seedUserOf } from "./users.ts";

// A user's rights, or a not-found RouteError when the node says the user does not exist.
export async function rightsOfUser(ledger: LedgerApi, user: string, unit: string): Promise<LedgerRight[]> {
  try {
    return await ledger.rights(user);
  } catch (error) {
    if (isUserNotFound(error)) throw notFound(`${unit} has no user "${user}". Create it first`);
    throw routeErrorOf(error, `reading the rights of ${user} on ${unit}`);
  }
}

export async function grant(body: GrantRequest, ctx: ServerContext): Promise<GrantResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const ledger = adminLedger(ctx, body.on);
  const local = () => asAdmin(`reading the parties of ${body.on}`, () => localPartiesOf(ledger));
  const requested = await resolveRights(rightsOf(body.rights), body.on, state, local);

  const before = await rightsOfUser(ledger, body.user, body.on);
  const granted = requested.filter((right) => !before.some((has) => sameRight(has, right)));
  const alreadyHeld = requested.filter((right) => before.some((has) => sameRight(has, right)));
  if (granted.length > 0) await asAdmin(`granting rights to ${body.user} on ${body.on}`, () => ledger.grantRights(body.user, granted));
  const after = granted.length > 0 ? await rightsOfUser(ledger, body.user, body.on) : before;

  const name = partyNamer(state);
  const statement = grantStatement(body.user, body.on, before, requested, name);
  const unreported = granted.filter((right) => !after.some((has) => sameRight(has, right)));
  if (unreported.length > 0)
    statement.push(`${body.on} does not report ${unreported.map((right) => `"${describeRight(right, name)}"`).join(", ")} yet. Read the user again to see.`);
  if (granted.length > 0) {
    ctx.events.publish(PERMISSIONS_TOPICS.users, { unit: body.on, userId: body.user });
    ctx.log(`permissions: granted ${granted.map((right) => describeRight(right)).join(", ")} to ${body.user} on ${body.on}`);
  }
  return { unit: body.on, user: body.user, granted, alreadyHeld, rights: after, statement };
}

export async function revoke(body: RevokeRequest, ctx: ServerContext): Promise<RevokeResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const role = sandtableRole(body.user);
  if (SANDTABLE_USERS.includes(body.user) || role !== null)
    throw invalid(`"${body.user}" is a user Sandtable needs, so its rights are not revoked here. ${role ?? ""}`.trim());
  const ledger = adminLedger(ctx, body.on);
  let localParties: string[] | null = null;
  const local = async (): Promise<string[]> => (localParties ??= await asAdmin(`reading the parties of ${body.on}`, () => localPartiesOf(ledger)));
  const requested = await resolveRights(rightsOf(body.rights), body.on, state, local);

  const current = await rightsOfUser(ledger, body.user, body.on);
  const effects = revokeEffects(current, requested);
  const revoked = effects.filter((effect) => effect.held).map((effect) => effect.right);
  const notHeld = effects.filter((effect) => !effect.held).map((effect) => effect.right);

  const seeded = seedUserOf(spec, body.on, body.user);
  const declared =
    seeded === undefined
      ? []
      : await local().then((parties) => seeded.rights.map((right) => specRightToLedger(right, (alias) => resolveAlias(alias, body.on, state, parties))));
  const inSpec = (right: LedgerRight): boolean => declared.some((entry) => entry !== null && sameRight(entry, right));
  const name = partyNamer(state);
  const { stopsWorking, statement } = revokeStatement(body.user, body.on, effects, name, inSpec);

  if (!flagOf(body.confirm, false)) {
    const next = revoked.length === 0 ? "Nothing would be revoked." : "Nothing was revoked yet. Confirm to revoke.";
    return { unit: body.on, user: body.user, applied: false, effects, revoked, notHeld, rights: current, stopsWorking, statement: [...statement, next] };
  }

  if (revoked.length > 0) await asAdmin(`revoking rights from ${body.user} on ${body.on}`, () => ledger.revokeRights(body.user, revoked));
  const after = revoked.length > 0 ? await rightsOfUser(ledger, body.user, body.on) : current;
  const remaining = revoked.filter((right) => after.some((has) => sameRight(has, right)));
  if (remaining.length > 0)
    statement.push(`${body.on} still reports ${remaining.map((right) => `"${describeRight(right, name)}"`).join(", ")}. Read the user again to see.`);
  if (revoked.length > 0) {
    ctx.events.publish(PERMISSIONS_TOPICS.users, { unit: body.on, userId: body.user });
    ctx.log(`permissions: revoked ${revoked.map((right) => describeRight(right)).join(", ")} from ${body.user} on ${body.on}`);
  }
  return { unit: body.on, user: body.user, applied: true, effects, revoked, notHeld, rights: after, stopsWorking, statement };
}
