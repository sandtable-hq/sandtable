// "Add to spec" (PLAN.md sections 7.4 and 7.6). A party, user, or DAR made through Sandtable is
// shown as not in the spec until the developer asks for it to be added. Then this turns it into the
// model's adopt-* changes and hands them to the network service, which writes the spec file and
// answers with the plan for the new revision. Nothing on the network changes here. With `preview`,
// it answers with the changes and writes nothing.

import { isDarByPath, linksOf, type NetworkChange, type NetworkSpec, type SeedDarPath, type ServerContext, type ValidatorUnitSpec } from "@sandtable/model";
import { flagOf, hintOf, isPartyId, listOf, type AdoptRequest } from "../shared/requests.ts";
import type { AdoptResponse, PartyRow } from "../shared/types.ts";
import { adminLedger, requireValidator, type DeployDeps } from "./context.ts";
import { invalid, notFound } from "./errors.ts";
import { localParties, partyRow } from "./parties.ts";
import { samePath } from "./spec-dars.ts";
import { readUnitUsers, specRightsOf } from "./users.ts";

interface Adoption {
  changes: NetworkChange[];
  summary: string[];
}

function oneUnit(body: AdoptRequest, spec: NetworkSpec): string {
  const units = listOf(body.on);
  const [unit] = units;
  if (units.length !== 1 || unit === undefined) throw invalid(`name the one validator that hosts the ${body.kind}`);
  requireValidator(spec, unit);
  return unit;
}

function synchronizerNote(spec: NetworkSpec, unit: string): string[] {
  const validator = spec.units.find((candidate): candidate is ValidatorUnitSpec => candidate.kind === "validator" && candidate.id === unit);
  if (validator === undefined || linksOf(spec, validator).length <= 1) return [];
  return [`${unit} is linked to more than one synchronizer, so the spec needs the party's synchronizer. Add it to the entry by hand`];
}

function partyChange(row: PartyRow, spec: NetworkSpec): Adoption {
  if (row.alias === null) throw invalid(`${row.id} cannot be added to the spec: ${row.notAdoptable}`);
  return {
    changes: [{ op: "adopt-party", party: { alias: row.alias, on: row.unit } }],
    summary: [`Adds the party "${row.alias}" on ${row.unit} to seed.parties. It is ${row.id}`, ...synchronizerNote(spec, row.unit)],
  };
}

async function adoptParty(body: AdoptRequest, spec: NetworkSpec, ctx: ServerContext): Promise<Adoption> {
  const unit = oneUnit(body, spec);
  const state = await ctx.network.state();
  const parties = (await localParties(adminLedger(ctx, unit))).map((id) => partyRow(unit, id, spec, state));
  const row = parties.find((party) => (isPartyId(body.id) ? party.id === body.id : party.alias === body.id || hintOf(party.id) === body.id));
  if (row === undefined) throw notFound(`${unit} hosts no party ${isPartyId(body.id) ? body.id : `with the alias "${body.id}"`}`);
  if (row.inSpec) return { changes: [], summary: [`The party "${row.alias}" on ${unit} is already in the spec`] };
  if (!row.adoptable) throw invalid(`${row.id} cannot be added to the spec: ${row.notAdoptable}`);
  return partyChange(row, spec);
}

async function adoptUser(body: AdoptRequest, spec: NetworkSpec, ctx: ServerContext): Promise<Adoption> {
  const unit = oneUnit(body, spec);
  const { users, parties } = await readUnitUsers(ctx, unit, spec);
  const user = users.find((candidate) => candidate.id === body.id);
  if (user === undefined) throw notFound(`${unit} has no user "${body.id}"`);
  if (user.inSpec) return { changes: [], summary: [`The user "${user.id}" on ${unit} is already in the spec`] };
  if (!user.adoptable) throw invalid(`The user "${user.id}" cannot be added to the spec: ${user.notAdoptable}`);
  const converted = specRightsOf(user.rights, unit, parties);
  if (!converted.ok) throw invalid(`The user "${user.id}" cannot be added to the spec: ${converted.reason}`);
  const adoption: Adoption = { changes: [], summary: [] };
  // Its parties first: the spec's rule is that a user's party rights name aliases declared on its validator.
  for (const party of converted.partiesToAdopt) {
    const step = partyChange(party, spec);
    adoption.changes.push(...step.changes);
    adoption.summary.push(...step.summary);
  }
  // The primary party, as an alias on the unit, when the spec can hold it.
  let primaryParty: string | undefined;
  let primaryNote: string | null = null;
  if (user.primaryParty !== null) {
    const row = parties.get(user.primaryParty);
    if (row === undefined) primaryNote = `${user.primaryParty} is not hosted on ${unit}`;
    else if (row.alias === null || (!row.inSpec && !row.adoptable)) primaryNote = row.notAdoptable ?? "it cannot be added to the spec";
    else {
      primaryParty = row.alias;
      if (!row.inSpec && !converted.partiesToAdopt.some((party) => party.id === row.id)) {
        const step = partyChange(row, spec);
        adoption.changes.push(...step.changes);
        adoption.summary.push(...step.summary);
      }
    }
  }
  adoption.changes.push({
    op: "adopt-user",
    user: { id: user.id, on: unit, rights: converted.rights, ...(primaryParty === undefined ? {} : { primaryParty }) },
  });
  const rights = converted.rights.length === 0 ? "no rights" : `${converted.rights.length} right${converted.rights.length === 1 ? "" : "s"}`;
  const primary = primaryParty === undefined ? "" : `, and "${primaryParty}" as its primary party`;
  adoption.summary.push(`Adds the user "${user.id}" on ${unit} with ${rights}${primary} to seed.users`);
  if (primaryNote !== null) adoption.summary.push(`Its primary party is not recorded: ${primaryNote}`);
  return adoption;
}

async function adoptDar(body: AdoptRequest, spec: NetworkSpec, ctx: ServerContext, deps: DeployDeps): Promise<Adoption> {
  const paths = await deps.paths(ctx);
  const stored = await deps.store(paths).list();
  const id = body.id.toLowerCase();
  const matches = stored.filter((dar) => dar.sha256 === id || (id.length >= 8 && dar.sha256.startsWith(id)));
  const [record] = matches;
  if (matches.length > 1) throw invalid(`More than one stored DAR has a checksum starting with ${body.id}. Give more of it`);
  if (record === undefined) throw notFound(`No DAR uploaded through Sandtable has the checksum ${body.id}`);

  const requested = listOf(body.on);
  const validators = new Set(spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id));
  const units = requested.length > 0 ? requested : record.uploadedTo.filter((unit) => validators.has(unit));
  if (units.length === 0) throw invalid(`${record.fileName} was not uploaded to any validator of the spec. Name the validators`);
  for (const unit of units) requireValidator(spec, unit);

  // A DAR named by URL is never one Sandtable stored, so only entries by path can match.
  const existing = spec.seed.dars.filter(isDarByPath).find((entry) => samePath(paths.specDir, entry.path, record.specPath));
  const on = [...new Set([...(existing?.on ?? []), ...units])];
  if (existing !== undefined && on.length === existing.on.length) {
    return { changes: [], summary: [`${existing.path} is already in the spec on ${existing.on.join(", ")}`] };
  }
  const dar: SeedDarPath = { path: existing?.path ?? record.specPath, on };
  const summary = [
    existing === undefined
      ? `Adds ${dar.path} on ${on.join(", ")} to seed.dars`
      : `Adds ${units.filter((unit) => !existing.on.includes(unit)).join(", ")} to the seed.dars entry for ${dar.path}`,
  ];
  if (dar.path.includes("/.sandtable/") || dar.path.startsWith(".sandtable/")) {
    summary.push("The path is Sandtable's stored copy, under .sandtable/, which is not committed. Copy the DAR into the project to share the spec");
  }
  return { changes: [{ op: "adopt-dar", dar }], summary };
}

export async function adopt(body: AdoptRequest, ctx: ServerContext, deps: DeployDeps): Promise<AdoptResponse> {
  const spec = await ctx.network.spec();
  const adoption =
    body.kind === "party" ? await adoptParty(body, spec, ctx) : body.kind === "user" ? await adoptUser(body, spec, ctx) : await adoptDar(body, spec, ctx, deps);
  if (flagOf(body.preview, false) || adoption.changes.length === 0) return { ...adoption, plan: null };
  const baseRevision = body.baseRevision ?? (await ctx.network.snapshot()).specRevision;
  const plan = await ctx.network.change({ baseRevision, changes: adoption.changes });
  ctx.log(`deploy: added to the spec: ${adoption.summary.join("; ")}`);
  return { ...adoption, plan };
}
