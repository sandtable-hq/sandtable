// "Add to spec" for a user (PLAN.md sections 7.4 and 7.6). A user made through Sandtable is shown
// as not in the spec until the developer asks for it to be added. This turns it, with the parties
// its rights and primary party name, into the model's adopt-party and adopt-user changes and hands
// them to the network service, which writes the spec file and answers with the plan for the new
// revision. For a user the spec has, the adopt-user change carries only what its entry lacks, and
// the network service merges it in. Nothing on the network changes here. With `preview`, it answers
// with the changes and writes nothing.

import { linksOf, type NetworkChange, type Plan, type ServerContext, type ValidatorUnitSpec } from "@sandtable/model";
import { flagOf, type AdoptUserRequest } from "../shared/requests.ts";
import type { AdoptUserResponse } from "../shared/types.ts";
import { readUnit, requireValidator } from "./context.ts";
import { asAdmin, asRouteError, invalid, notFound } from "./errors.ts";
import { adoptionOf, seedUserOf } from "./users.ts";

export async function adoptUser(body: AdoptUserRequest, ctx: ServerContext): Promise<AdoptUserResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const read = await asAdmin(`reading the users of ${body.on}`, () => readUnit(ctx, body.on));
  const user = read.users.find((candidate) => candidate.id === body.user);
  if (user === undefined) {
    if (seedUserOf(spec, body.on, body.user) !== undefined)
      return { changes: [], summary: [`The user "${body.user}" on ${body.on} is already in the spec`], plan: null };
    throw notFound(`${body.on} has no user "${body.user}"`);
  }
  const adoption = adoptionOf(user, body.on, spec, state, read.localParties);
  if (!adoption.ok) throw invalid(`The user "${body.user}" cannot be added to the spec: ${adoption.reason}`);
  if (adoption.nothing) {
    const summary = [`The user "${body.user}" on ${body.on} is already in the spec with every right it has`];
    if (adoption.primaryNote !== null) summary.push(`Its primary party is not recorded: ${adoption.primaryNote}`);
    return { changes: [], summary, plan: null };
  }

  const changes: NetworkChange[] = [];
  const summary: string[] = [];
  const validator = spec.units.find((unit): unit is ValidatorUnitSpec => unit.kind === "validator" && unit.id === body.on);
  const linkedToSeveral = validator !== undefined && linksOf(spec, validator).length > 1;
  // Its parties first: the spec's rule is that a user's party rights and primary party name aliases
  // declared on its validator.
  for (const party of adoption.partiesToAdopt) {
    changes.push({ op: "adopt-party", party: { alias: party.alias, on: body.on } });
    summary.push(`Adds the party "${party.alias}" on ${body.on} to seed.parties. It is ${party.id}`);
  }
  if (adoption.partiesToAdopt.length > 0 && linkedToSeveral)
    summary.push(`${body.on} is linked to more than one synchronizer, so the spec needs each party's synchronizer. Add it to the entries by hand`);
  const entry = { id: user.id, on: body.on, rights: adoption.rights, ...(adoption.primaryParty === undefined ? {} : { primaryParty: adoption.primaryParty }) };
  changes.push({ op: "adopt-user", user: entry });
  const count = adoption.rights.length;
  const rights = count === 0 ? "no rights" : `${count} right${count === 1 ? "" : "s"}`;
  if (adoption.seeded === undefined) {
    const primary = adoption.primaryParty === undefined ? "" : `, and "${adoption.primaryParty}" as its primary party`;
    summary.push(`Adds the user "${user.id}" on ${body.on} with ${rights}${primary} to seed.users`);
  } else {
    if (count > 0) summary.push(`Adds ${rights} to the seed.users entry for "${user.id}" on ${body.on}`);
    if (adoption.primaryParty !== undefined) summary.push(`Sets the primary party of that entry to "${adoption.primaryParty}"`);
  }
  if (adoption.primaryNote !== null) summary.push(`Its primary party is not recorded: ${adoption.primaryNote}`);

  if (flagOf(body.preview, false)) return { changes, summary, plan: null };
  let plan: Plan;
  try {
    const baseRevision = body.baseRevision ?? (await ctx.network.snapshot()).specRevision;
    plan = await ctx.network.change({ baseRevision, changes });
  } catch (error) {
    throw asRouteError(error);
  }
  ctx.log(`permissions: added to the spec: ${summary.join("; ")}`);
  return { changes, summary, plan };
}
