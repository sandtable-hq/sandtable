// Seeding a validator (PLAN.md section 7.6): the spec's parties on it, their hosting on other
// validators (PLAN.md milestone B), its users with their rights and primary parties, and the DARs
// that target it. Four steps, in that order. Each step reads the spec from its context
// when it runs, works through the entries in the order written, and records how each went in
// `state.units[id].seed`, keyed "party:<alias>", "hosting:<alias>", "user:<id>", or "dar:<path>", with the entry's
// fingerprint. An entry whose fingerprint is recorded as done is skipped, so running a seed again
// changes nothing, and an edited entry is applied again. Seed only adds: an entry removed from the
// spec deletes nothing on the ledger.
//
// Party allocation is not idempotent: a second allocation with the same hint fails or makes another
// party. So the step first lists the participant's parties and takes one with the hint, which is
// what a step interrupted between the allocation and saving state finds when it runs again.
//
// Sandtable's admin user gets CanActAs for each party on the validator that allocates it, as the
// Deploy screen's allocation does, so the command form can submit as a seed party. ParticipantAdmin
// alone cannot submit as a party ("Give the user rights to each party", the JSON Ledger API tutorial
// on docs.canton.network; the hosting suite's first run got 403 without it). A party allocated now
// gets it in the same call; one found already allocated gets it granted when it lacks it.
//
// A DAR's path stays as the spec writes it, relative to the spec's folder, in its seed key, and a DAR
// named by URL is keyed by its URL (model darKeyOf). The step reads the file, or the checked copy of
// the download (model darFileOf), resolved against `ctx.specDir`, and refuses one whose sha256 differs
// from the one its entry gives.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isAbsolute, resolve } from "node:path";
import {
  darFileOf,
  darKeyOf,
  hostingOf,
  hostingRevision,
  isMultiHosted,
  partyHintForAlias,
  revisionOf,
  type AdminApi,
  type HostingPermission,
  type LedgerApi,
  type LedgerRight,
  type NetworkSpec,
  type SeedDar,
  type SeedParty,
  type SeedUser,
  type SpecRight,
  type StepContext,
  type StepDef,
  type TopologyStoreRef,
  type UnitState,
} from "@sandtable/model";
import { ADMIN_USER, READER_USER } from "./config.ts";
import { waitUntil } from "./steps.ts";

export function partyKey(alias: string): string {
  return `party:${alias}`;
}
export function hostingKey(alias: string): string {
  return `hosting:${alias}`;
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
      let adminRights: LedgerRight[] | null = null;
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
            party = await ledger.allocateParty({ hint, grantActAsTo: ADMIN_USER, ...(synchronizerId === undefined ? {} : { synchronizerId }) });
            listed.push({ party, local: true });
            ctx.log(`allocated ${entry.alias} on ${id}: ${party}`);
          } else {
            ctx.log(`${entry.alias} is already on ${id}: ${party}`);
            adminRights ??= await ledger.rights(ADMIN_USER);
            const found = party;
            if (!adminRights.some((right) => right.kind === "actAsAnyParty" || (right.kind === "actAs" && right.party === found))) {
              await ledger.grantRights(ADMIN_USER, [{ kind: "actAs", party }]);
              adminRights.push({ kind: "actAs", party });
              ctx.log(`granted ${ADMIN_USER} act-as ${entry.alias} on ${id}`);
            }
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

// The party an alias names, as the validator that allocated it, `on`, recorded it. A user on another
// host of the party gets its rights to the same party.
function partyOf(ctx: StepContext, id: string, alias: string): string {
  const owner = ctx.spec.seed.parties.find((party) => party.alias === alias)?.on ?? id;
  const found = ctx.state.units[owner]?.parties[alias];
  if (found === undefined) throw new Error(`the party "${alias}" is not allocated on ${owner === id ? "this unit" : owner} yet`);
  return found;
}

// A right as the spec writes it, with the alias resolved to its party.
function ledgerRight(right: SpecRight, party: (alias: string) => string): LedgerRight {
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
          const party = (alias: string): string => partyOf(ctx, id, alias);
          const rights = entry.rights.map((right) => ledgerRight(right, party));
          const primaryParty = entry.primaryParty === undefined ? undefined : party(entry.primaryParty);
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

// ---------------------------------------------------------------------------------------------
// Hosting (PLAN.md milestone B, phase B1)
//
// A party with other hosts, permissions, or a threshold (model hosting.ts) is hosted as the spec
// says once every party exists: its owner, the validator that allocated it, proposes the mapping,
// then each other host, until it is in effect. The docs' multi-hosting procedure has the owner and
// every new host propose the same mapping; a host whose signature is not needed is not asked. Then
// the step waits until every host reads it, so users on the hosts are granted rights to a party
// their participant hosts. A host the mapping adds to a party that already has contracts would
// not have them, so that is refused. A party that no longer asks for more than its own validator
// is put back to it, and its record removed.

// How long a proposal is given to take effect before the next host proposes it, and how often the
// mapping is read meanwhile.
export interface HostingTiming {
  settleMs: number;
  pollMs: number;
}
const TIMING: HostingTiming = { settleMs: 8_000, pollMs: 1_000 };

interface Mapping {
  serial: number;
  threshold: number;
  hosts: { participant: string; permission: HostingPermission }[];
}

function adminOf(ctx: StepContext, unit: string): AdminApi {
  if (ctx.nodes.admin === undefined) throw new Error("this node access has no Admin API, which hosting a party on several validators needs");
  return ctx.nodes.admin(unit);
}

// A unit's participant, by the uid topology names it by: name::namespace.
async function participantOf(ctx: StepContext, unit: string): Promise<string> {
  const id = ctx.state.units[unit]?.identity?.participantId ?? (await ctx.nodes.ledger(unit, { userId: ADMIN_USER }).participantId());
  return id.startsWith("PAR::") ? id.slice("PAR::".length) : id;
}

// The synchronizer's store, as a unit's participant names it.
async function storeOf(ctx: StepContext, unit: string, entry: SeedParty): Promise<TopologyStoreRef> {
  const stores = (await adminOf(ctx, unit).participant.topology.stores()).filter((store) => store.kind === "synchronizer");
  if (stores.length === 1) return stores[0]!;
  const synchronizerId = await synchronizerFor(ctx.nodes.ledger(unit, { userId: ADMIN_USER }), entry);
  const found = stores.find((store) => store.kind === "synchronizer" && synchronizerId !== undefined && store.synchronizerId.startsWith(synchronizerId));
  if (found === undefined) throw new Error(`${unit} has ${stores.length} synchronizer stores; name the party's synchronizer`);
  return found;
}

async function mappingOn(ctx: StepContext, unit: string, store: TopologyStoreRef, party: string): Promise<Mapping | null> {
  const rows = await adminOf(ctx, unit).participant.topology.transactions({ store, mapping: "party-to-participant", filter: party });
  const row = rows.filter((candidate) => candidate.key === party && candidate.operation === "add-replace").at(-1);
  if (row === undefined || row.content.kind !== "party-to-participant") return null;
  return {
    serial: row.serial,
    threshold: row.content.threshold,
    hosts: row.content.participants.map((host) => ({ participant: host.participant, permission: host.permission })),
  };
}

function sameHosting(mapping: Mapping | null, wanted: Omit<Mapping, "serial">): boolean {
  if (mapping === null || mapping.threshold !== wanted.threshold || mapping.hosts.length !== wanted.hosts.length) return false;
  return wanted.hosts.every((host) => mapping.hosts.some((held) => held.participant === host.participant && held.permission === host.permission));
}

// Whether the party has an active contract, read by Sandtable's reader on its owner.
async function hasContracts(ctx: StepContext, owner: string, party: string): Promise<boolean> {
  const ledger = ctx.nodes.ledger(owner, { userId: READER_USER });
  const { offset } = await ledger.ledgerEnd([]);
  if (offset === 0) return false;
  const page = await ledger.activeContracts({ atOffset: offset, filter: { kind: "parties", parties: [party] }, pageSize: 1, pageToken: null });
  return page.contracts.length > 0;
}

async function settles(check: () => Promise<boolean>, ms: number, pollMs: number, signal: AbortSignal): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= until || signal.aborted) return false;
    await sleep(pollMs, undefined, { signal }).catch(() => undefined);
  }
}

async function host(ctx: StepContext, owner: string, entry: SeedParty, timing: HostingTiming): Promise<void> {
  const { settleMs, pollMs } = timing;
  const party = ctx.state.units[owner]?.parties[entry.alias];
  if (party === undefined) throw new Error(`the party "${entry.alias}" is not allocated on ${owner} yet`);
  const asked = hostingOf(entry);
  const units = asked.hosts.map((item) => item.unit);
  const uids = new Map<string, string>();
  for (const unit of units) uids.set(unit, await participantOf(ctx, unit));
  const wanted = { threshold: asked.threshold, hosts: asked.hosts.map((item) => ({ participant: uids.get(item.unit)!, permission: item.permission })) };
  const stores = new Map<string, TopologyStoreRef>();
  for (const unit of units) stores.set(unit, await storeOf(ctx, unit, entry));

  const before = await mappingOn(ctx, owner, stores.get(owner)!, party);
  if (sameHosting(before, wanted)) {
    ctx.log(`${entry.alias} is already hosted as the spec says`);
    return;
  }
  const added = wanted.hosts.filter((item) => !(before?.hosts ?? []).some((held) => held.participant === item.participant));
  if (added.length > 0 && (await hasContracts(ctx, owner, party))) {
    const names = added.map((item) => units.find((unit) => uids.get(unit) === item.participant) ?? item.participant);
    throw new Error(
      `${entry.alias} already has contracts, so ${names.join(", ")} cannot become ${names.length === 1 ? "a host" : "hosts"}: ${names.length === 1 ? "it" : "they"} would not have them. Copying a party's contracts to a new host is not supported yet`,
    );
  }

  const serial = (before?.serial ?? 0) + 1;
  const inEffect = async (unit: string): Promise<boolean> => sameHosting(await mappingOn(ctx, unit, stores.get(unit)!, party), wanted);
  let lastError: unknown = null;
  for (const unit of units) {
    ctx.progress?.(`${unit} proposes ${entry.alias}'s hosting`);
    try {
      await adminOf(ctx, unit).participant.proposeHosting({ store: stores.get(unit)!, party, serial, ...wanted });
    } catch (error) {
      // Proposed already elsewhere and in effect, its serial is no longer the next one.
      lastError = error;
    }
    if (await settles(() => inEffect(owner), settleMs, pollMs, ctx.signal)) break;
  }
  for (const unit of units) {
    ctx.progress?.(`waiting for ${unit} to read ${entry.alias}'s hosting`);
    await waitUntil(
      async () => {
        if (await inEffect(unit)) return true;
        if (lastError !== null && unit === owner) throw lastError;
        return false;
      },
      ctx.signal,
      `${entry.alias}'s hosting on ${unit}`,
      pollMs,
    );
  }
  ctx.log(`hosted ${entry.alias}: ${asked.hosts.map((item) => `${item.unit} ${item.permission}`).join(", ")}, threshold ${asked.threshold}`);
}

export function seedHostingStep(id: string, timing: HostingTiming = TIMING): StepDef {
  return {
    id: `${id}:seed-hosting`,
    class: "safe",
    title: `Host the seed's parties of ${id} on their other validators`,
    interrupts: null,
    loses: null,
    deadlineMs: 300_000,
    async probe(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) return "not-done";
      for (const entry of partiesOn(ctx.spec, id)) {
        const key = hostingKey(entry.alias);
        if (isMultiHosted(entry) ? !current(unit, key, await hostingRevision(entry)) : unit.seed[key] !== undefined) return "not-done";
      }
      return "done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      const failures: string[] = [];
      for (const entry of partiesOn(ctx.spec, id)) {
        const key = hostingKey(entry.alias);
        const multi = isMultiHosted(entry);
        const fingerprint = await hostingRevision(entry);
        if (multi ? current(unit, key, fingerprint) : unit.seed[key] === undefined) continue;
        try {
          await host(ctx, id, entry, timing);
          if (multi) record(unit, key, fingerprint, null);
          else delete unit.seed[key];
        } catch (error) {
          record(unit, key, fingerprint, messageOf(error));
          failures.push(`${entry.alias}: ${messageOf(error)}`);
        }
      }
      if (failures.length > 0) throw failedEntries(id, "party hostings", failures);
    },
  };
}

// Parties first, then their hosting, then users and rights, then DARs (PLAN.md section 7.6). The
// engine runs each position for every unit before the next, so every party exists before it is
// hosted elsewhere, and every host has it before any user is granted it.
export function seedSteps(id: string): StepDef[] {
  return [seedPartiesStep(id), seedHostingStep(id), seedUsersStep(id), seedDarsStep(id)];
}
