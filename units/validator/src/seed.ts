// Seeding a validator (PLAN.md section 7.6): the spec's parties on it, its users with their rights
// and primary parties, and the DARs that target it. Three steps, in that order. Each step reads the spec from its context
// when it runs, works through the entries in the order written, and records how each went in
// `state.units[id].seed`, keyed "party:<alias>", "user:<id>", or "dar:<path>", with the entry's
// fingerprint. An entry whose fingerprint is recorded as done is skipped, so running a seed again
// changes nothing, and an edited entry is applied again. Seed only adds: an entry removed from the
// spec deletes nothing on the ledger.
//
// Party allocation is not idempotent: a second allocation with the same hint fails or makes another
// party. So the step first lists the participant's parties and takes one with the hint, which is
// what a step interrupted between the allocation and saving state finds when it runs again.
//
// A DAR's path stays as the spec writes it, relative to the spec's folder, in its seed key, and a DAR
// named by URL is keyed by its URL (model darKeyOf). The step reads the file, or the checked copy of
// the download (model darFileOf), resolved against `ctx.specDir`, and refuses one whose sha256 differs
// from the one its entry gives.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  darFileOf,
  darKeyOf,
  partyHintForAlias,
  revisionOf,
  type LedgerApi,
  type LedgerRight,
  type NetworkSpec,
  type SeedDar,
  type SeedParty,
  type SeedUser,
  type SpecRight,
  type StepContext,
  type StepDef,
  type UnitState,
} from "@sandtable/model";
import { ADMIN_USER } from "./config.ts";

export function partyKey(alias: string): string {
  return `party:${alias}`;
}
export function userKey(id: string): string {
  return `user:${id}`;
}
// `path` as the spec writes it.
export function darKey(path: string): string {
  return `dar:${path}`;
}

// Where a seed DAR is on disk: its path resolved against the spec's folder.
export function darFile(ctx: Pick<StepContext, "specDir">, path: string): string {
  return resolve(ctx.specDir, path);
}

// Before StepContext.specDir, seed keys held the resolved path. An entry recorded that way, done
// with the same bytes, moves to the key as the spec writes it, without uploading again.
function adoptResolvedKey(unit: UnitState, ctx: StepContext, path: string, fingerprint: string): boolean {
  const old = darKey(darFile(ctx, path));
  if (isAbsolute(path) || !current(unit, old, fingerprint)) return false;
  const entry = unit.seed[old];
  if (entry === undefined) return false;
  unit.seed[darKey(path)] = entry;
  delete unit.seed[old];
  return true;
}

// Fingerprints: what was applied. The planner compares the same values to decide whether a unit
// needs seeding, so they are the model's content hash of the entry as the spec writes it, and a
// DAR's sha256.
export function partyFingerprint(entry: SeedParty): Promise<string> {
  return revisionOf(entry);
}
export function userFingerprint(entry: SeedUser): Promise<string> {
  return revisionOf(entry);
}
export function darFingerprint(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function partiesOn(spec: NetworkSpec, id: string): SeedParty[] {
  return spec.seed.parties.filter((party) => party.on === id);
}
export function usersOn(spec: NetworkSpec, id: string): SeedUser[] {
  return spec.seed.users.filter((user) => user.on === id);
}
export function darsOn(spec: NetworkSpec, id: string): SeedDar[] {
  return spec.seed.dars.filter((dar) => dar.on.includes(id));
}

function unitState(ctx: StepContext, id: string): UnitState {
  const unit = ctx.state.units[id];
  if (unit === undefined) throw new Error(`state has no entry for ${id}. The operation engine creates it before the unit's steps run`);
  return unit;
}

function current(unit: UnitState, key: string, fingerprint: string): boolean {
  const entry = unit.seed[key];
  return entry !== undefined && entry.status === "done" && entry.fingerprint === fingerprint;
}

function record(unit: UnitState, key: string, fingerprint: string, failure: string | null): void {
  unit.seed[key] = {
    status: failure === null ? "done" : "failed",
    fingerprint,
    at: new Date().toISOString(),
    ...(failure === null ? {} : { detail: failure }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failedEntries(id: string, what: string, failures: string[]): Error {
  return new Error(`${failures.length} of ${id}'s ${what} failed: ${failures.join("; ")}`);
}

// A party names its synchronizer when the validator is linked to more than one. With one link,
// the participant's only synchronizer is meant.
async function synchronizerFor(ledger: LedgerApi, entry: SeedParty): Promise<string | undefined> {
  if (entry.synchronizer === undefined) return undefined;
  const connected = await ledger.connectedSynchronizers();
  if (connected.length <= 1) return undefined;
  const found = connected.find((item) => item.alias === entry.synchronizer);
  if (found === undefined) throw new Error(`${entry.on} is not connected to ${entry.synchronizer}`);
  return found.synchronizerId;
}

export function seedPartiesStep(id: string): StepDef {
  return {
    id: `${id}:seed-parties`,
    class: "safe",
    title: `Allocate the seed's parties on ${id}`,
    interrupts: null,
    loses: null,
    deadlineMs: 120_000,
    async probe(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) return "not-done";
      for (const entry of partiesOn(ctx.spec, id)) {
        if (!current(unit, partyKey(entry.alias), await partyFingerprint(entry)) || unit.parties[entry.alias] === undefined) return "not-done";
      }
      return "done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      const ledger = ctx.nodes.ledger(id, { userId: ADMIN_USER });
      let listed: { party: string; local: boolean }[] | null = null;
      const failures: string[] = [];
      for (const entry of partiesOn(ctx.spec, id)) {
        const key = partyKey(entry.alias);
        const fingerprint = await partyFingerprint(entry);
        if (current(unit, key, fingerprint) && unit.parties[entry.alias] !== undefined) continue;
        try {
          const hint = partyHintForAlias(entry.alias);
          listed ??= await ledger.parties();
          let party = listed.find((item) => item.local && item.party.startsWith(`${hint}::`))?.party;
          if (party === undefined) {
            const synchronizerId = await synchronizerFor(ledger, entry);
            party = await ledger.allocateParty({ hint, ...(synchronizerId === undefined ? {} : { synchronizerId }) });
            listed.push({ party, local: true });
            ctx.log(`allocated ${entry.alias} on ${id}: ${party}`);
          } else {
            ctx.log(`${entry.alias} is already on ${id}: ${party}`);
          }
          unit.parties[entry.alias] = party;
          record(unit, key, fingerprint, null);
        } catch (error) {
          record(unit, key, fingerprint, messageOf(error));
          failures.push(`${entry.alias}: ${messageOf(error)}`);
        }
      }
      if (failures.length > 0) throw failedEntries(id, "parties", failures);
    },
  };
}

// The party allocated on this unit for an alias.
function partyOf(alias: string, parties: Record<string, string>): string {
  const found = parties[alias];
  if (found === undefined) throw new Error(`the party "${alias}" is not allocated on this unit yet`);
  return found;
}

// A right as the spec writes it, with the alias resolved to the party allocated on this unit.
function ledgerRight(right: SpecRight, parties: Record<string, string>): LedgerRight {
  const party = (alias: string): string => partyOf(alias, parties);
  if ("actAs" in right) return { kind: "actAs", party: party(right.actAs) };
  if ("readAs" in right) return { kind: "readAs", party: party(right.readAs) };
  if ("executeAs" in right) return { kind: "executeAs", party: party(right.executeAs) };
  if ("actAsAnyParty" in right) return { kind: "actAsAnyParty" };
  if ("readAsAnyParty" in right) return { kind: "readAsAnyParty" };
  if ("executeAsAnyParty" in right) return { kind: "executeAsAnyParty" };
  return { kind: "participantAdmin" };
}

const rightKey = (right: LedgerRight): string => ("party" in right ? `${right.kind}:${right.party}` : right.kind);

export function seedUsersStep(id: string): StepDef {
  return {
    id: `${id}:seed-users`,
    class: "safe",
    title: `Create the seed's users on ${id} and grant their rights`,
    interrupts: null,
    loses: null,
    deadlineMs: 120_000,
    async probe(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) return "not-done";
      for (const entry of usersOn(ctx.spec, id)) if (!current(unit, userKey(entry.id), await userFingerprint(entry))) return "not-done";
      return "done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      const ledger = ctx.nodes.ledger(id, { userId: ADMIN_USER });
      const failures: string[] = [];
      for (const entry of usersOn(ctx.spec, id)) {
        const key = userKey(entry.id);
        const fingerprint = await userFingerprint(entry);
        if (current(unit, key, fingerprint)) continue;
        try {
          const rights = entry.rights.map((right) => ledgerRight(right, unit.parties));
          const primaryParty = entry.primaryParty === undefined ? undefined : partyOf(entry.primaryParty, unit.parties);
          // Creating a user that exists is not an error. Seed only adds: rights it has are kept.
          const { created } = await ledger.createUser({ id: entry.id, rights, ...(primaryParty === undefined ? {} : { primaryParty }) });
          if (!created) {
            const held = new Set((await ledger.rights(entry.id)).map(rightKey));
            const missing = rights.filter((right) => !held.has(rightKey(right)));
            if (missing.length > 0) await ledger.grantRights(entry.id, missing);
            // The entry names the user's primary party: the user that exists gets it, as the spec says.
            if (primaryParty !== undefined) {
              const current = (await ledger.users()).find((user) => user.id === entry.id)?.primaryParty ?? null;
              if (current !== primaryParty) {
                await ledger.setPrimaryParty(entry.id, primaryParty);
                ctx.log(`set the primary party of ${entry.id} on ${id} to ${entry.primaryParty}${current === null ? "" : `, it was ${current}`}`);
              }
            }
          }
          record(unit, key, fingerprint, null);
          ctx.log(`${created ? "created" : "updated"} user ${entry.id} on ${id}`);
        } catch (error) {
          record(unit, key, fingerprint, messageOf(error));
          failures.push(`${entry.id}: ${messageOf(error)}`);
        }
      }
      if (failures.length > 0) throw failedEntries(id, "users", failures);
    },
  };
}

export function seedDarsStep(id: string): StepDef {
  return {
    id: `${id}:seed-dars`,
    class: "safe",
    title: `Upload the seed's DARs to ${id}, with vetting`,
    interrupts: null,
    loses: null,
    deadlineMs: 300_000,
    async probe(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) return "not-done";
      try {
        for (const entry of darsOn(ctx.spec, id))
          if (!current(unit, darKey(darKeyOf(entry)), darFingerprint(await readFile(darFile(ctx, darFileOf(entry)))))) return "not-done";
      } catch {
        return "unknown";
      }
      return "done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      const ledger = ctx.nodes.ledger(id, { userId: ADMIN_USER });
      const failures: string[] = [];
      for (const entry of darsOn(ctx.spec, id)) {
        const name = darKeyOf(entry);
        const key = darKey(name);
        let fingerprint = "";
        try {
          const bytes = new Uint8Array(await readFile(darFile(ctx, darFileOf(entry))));
          fingerprint = darFingerprint(bytes);
          if (entry.sha256 !== undefined && fingerprint !== entry.sha256)
            throw new Error(`its sha256 is ${fingerprint}, but the spec says ${entry.sha256}. It was not uploaded`);
          if (current(unit, key, fingerprint)) continue;
          if ("path" in entry && adoptResolvedKey(unit, ctx, entry.path, fingerprint)) {
            ctx.log(`${entry.path} was already uploaded to ${id}; its record now names the path as the spec writes it`);
            continue;
          }
          // Uploading a DAR the participant has is harmless, so a step interrupted after the upload
          // simply uploads it again.
          await ledger.uploadDar(bytes, { vetAllPackages: true });
          record(unit, key, fingerprint, null);
          ctx.log(`uploaded and vetted ${name} on ${id}`);
        } catch (error) {
          record(unit, key, fingerprint, messageOf(error));
          failures.push(`${name}: ${messageOf(error)}`);
        }
      }
      if (failures.length > 0) throw failedEntries(id, "DARs", failures);
    },
  };
}

// Parties first, then users and rights, then DARs (PLAN.md section 7.6). The engine runs each
// position for every unit before the next, so every party exists before any user is granted it.
export function seedSteps(id: string): StepDef[] {
  return [seedPartiesStep(id), seedUsersStep(id), seedDarsStep(id)];
}
