// Changes the UI and CLI make (model plan.ts NetworkChange), written into the spec as the developer
// wrote it. Run intents are not in the spec (PLAN.md section 7.2): they are returned separately and
// recorded in state by the plan. A v2 network is read from several files (PLAN.md section 10.1), and
// each change goes to the file that declares what it changes (applyChangesToFiles).

import { posix } from "node:path";
import { NETWORK_API_VERSION, apiVersionOf, canonicalJson, type AppDef, type NetworkChange, type NetworkSpec, type RunIntent } from "@sandtable/model";
import type { SpecFile } from "@sandtable/store";
import { ServiceError } from "./errors.ts";

type Json = Record<string, unknown>;

export interface AppliedChanges {
  raw: Json;
  intents: Record<string, RunIntent>;
}

function asObject(value: unknown): Json | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

function listOf(owner: Json, key: string): unknown[] {
  const value = owner[key];
  if (value === undefined) {
    const created: unknown[] = [];
    owner[key] = created;
    return created;
  }
  if (!Array.isArray(value)) throw new ServiceError("invalid-spec", `the spec's ${key} is not a list`);
  return value as unknown[];
}

function seedOf(raw: Json): Json {
  const existing = asObject(raw["seed"]);
  if (existing !== null) return existing;
  if (raw["seed"] !== undefined) throw new ServiceError("invalid-spec", "the spec's seed is not an object");
  const created: Json = {};
  raw["seed"] = created;
  return created;
}

const idOf = (item: unknown): unknown => asObject(item)?.["id"];

// Applies changes to a copy of the spec's JSON. Problems with the changes themselves, such as adding
// a unit that exists, are invalid requests. Whether the result is a valid spec is checked after.
export function applyChanges(spec: unknown, changes: NetworkChange[]): AppliedChanges {
  const source = asObject(spec);
  if (source === null) throw new ServiceError("invalid-spec", "the spec is not a JSON object");
  const raw = structuredClone(source);
  const intents: Record<string, RunIntent> = {};
  const units = listOf(raw, "units");

  for (const change of changes) {
    switch (change.op) {
      case "add-validator": {
        if (units.some((unit) => idOf(unit) === change.id)) throw new ServiceError("invalid-request", `a unit "${change.id}" already exists`);
        units.push({ id: change.id, kind: "validator", ...(change.connects !== undefined ? { connects: change.connects } : {}) });
        break;
      }
      case "remove-unit": {
        const index = units.findIndex((unit) => idOf(unit) === change.id);
        if (index === -1) throw new ServiceError("invalid-request", `there is no unit "${change.id}" in the spec`);
        if (asObject(units[index])?.["kind"] === "sv")
          throw new ServiceError("invalid-request", `"${change.id}" is the sv unit, which founds the network and cannot be removed`);
        units.splice(index, 1);
        removeSeedOn(raw, change.id);
        break;
      }
      case "set-intent": {
        const unit = units.find((item) => idOf(item) === change.id);
        if (unit === undefined) throw new ServiceError("invalid-request", `there is no unit "${change.id}" in the spec`);
        if (change.intent === "offline" && asObject(unit)?.["kind"] === "sv") {
          throw new ServiceError(
            "invalid-request",
            `"${change.id}" is the sv unit, which cannot be taken offline: its participant, sequencer, and mediator are the synchronizer every validator connects to`,
          );
        }
        intents[change.id] = change.intent;
        break;
      }
      case "adopt-party":
        adoptParty(raw, change.party);
        break;
      case "adopt-user":
        adoptUser(raw, change.user);
        break;
      case "adopt-dar":
        adoptDar(raw, change.dar);
        break;
    }
  }
  return { raw, intents };
}

type AdoptedParty = Extract<NetworkChange, { op: "adopt-party" }>["party"];
type AdoptedUser = Extract<NetworkChange, { op: "adopt-user" }>["user"];
type AdoptedDar = Extract<NetworkChange, { op: "adopt-dar" }>["dar"];

function adoptParty(raw: Json, party: AdoptedParty): void {
  const parties = listOf(seedOf(raw), "parties");
  if (parties.some((item) => asObject(item)?.["alias"] === party.alias)) {
    throw new ServiceError("invalid-request", `the seed already declares a party "${party.alias}"`);
  }
  parties.push(party);
}

// A user the seed already declares on the same unit gets the change's rights merged into its entry,
// each right once, and the change's primary party, when it names one.
function adoptUser(raw: Json, user: AdoptedUser): void {
  const users = listOf(seedOf(raw), "users");
  const existing = users.map(asObject).find((item) => item?.["id"] === user.id && item?.["on"] === user.on);
  if (existing === undefined || existing === null) {
    users.push(user);
    return;
  }
  const rights = Array.isArray(existing["rights"]) ? (existing["rights"] as unknown[]) : [];
  const held = new Set(rights.map((right) => canonicalJson(right)));
  const merged = [...rights];
  for (const right of user.rights) {
    const key = canonicalJson(right);
    if (held.has(key)) continue;
    held.add(key);
    merged.push(right);
  }
  existing["rights"] = merged;
  if (user.primaryParty !== undefined) existing["primaryParty"] = user.primaryParty;
}

// A DAR the seed already lists gets the new targets added to its entry.
function adoptDar(raw: Json, dar: AdoptedDar): void {
  const dars = listOf(seedOf(raw), "dars");
  const existing = dars.map(asObject).find((item) => item?.["path"] === dar.path);
  if (existing === undefined || existing === null) {
    dars.push(dar);
    return;
  }
  const targets = Array.isArray(existing["on"]) ? (existing["on"] as unknown[]) : [];
  existing["on"] = [...targets, ...dar.on.filter((target) => !targets.includes(target))];
}

// A removed validator takes its seed entries with it: parties and users on it, and its place in the
// DARs' targets. Seed only adds, so this deletes nothing on the ledger (PLAN.md section 7.6).
function removeSeedOn(raw: Json, id: string): void {
  const seed = asObject(raw["seed"]);
  if (seed === null) return;
  const on = (item: unknown): unknown => asObject(item)?.["on"];
  if (Array.isArray(seed["parties"])) seed["parties"] = (seed["parties"] as unknown[]).filter((party) => on(party) !== id);
  if (Array.isArray(seed["users"])) seed["users"] = (seed["users"] as unknown[]).filter((user) => on(user) !== id);
  if (Array.isArray(seed["dars"])) {
    seed["dars"] = (seed["dars"] as unknown[]).flatMap((dar) => {
      const object = asObject(dar);
      const targets = object?.["on"];
      if (object === null || !Array.isArray(targets)) return [dar];
      const kept = (targets as unknown[]).filter((target) => target !== id);
      return kept.length === 0 ? [] : [{ ...object, on: kept }];
    });
  }
}

// The spec with units removed by a change put back, with their seed entries: parties and users on
// them, and their place in DAR targets, as the spec before the change had them. Anything else in the
// current spec is kept. A v1 spec lists its units as `units`; a v2 network or app spec lists its
// validators as `validators`.
export function restoreRemoved(current: unknown, before: unknown, removed: string[], unitsKey: "units" | "validators" = "units"): Json {
  const source = asObject(before);
  const out = structuredClone(asObject(current));
  if (source === null || out === null) throw new ServiceError("internal", "the spec to restore is not a JSON object");
  const units = listOf(out, unitsKey);
  const beforeUnits = Array.isArray(source[unitsKey]) ? (source[unitsKey] as unknown[]) : [];
  beforeUnits.forEach((unit, index) => {
    const id = idOf(unit);
    if (typeof id !== "string" || !removed.includes(id) || units.some((item) => idOf(item) === id)) return;
    units.splice(Math.min(index, units.length), 0, structuredClone(unit));
  });
  const beforeSeed = asObject(source["seed"]);
  if (beforeSeed === null) return out;
  const seed = seedOf(out);
  const on = (item: unknown): unknown => asObject(item)?.["on"];
  for (const key of ["parties", "users"] as const) {
    const entries = Array.isArray(beforeSeed[key]) ? (beforeSeed[key] as unknown[]) : [];
    // A list is touched only when it gets something back, so a file keeps the shape it was written in.
    if (!entries.some((entry) => removed.includes(String(on(entry))))) continue;
    const list = listOf(seed, key);
    const same = (a: unknown, b: unknown): boolean =>
      key === "parties" ? asObject(a)?.["alias"] === asObject(b)?.["alias"] : idOf(a) === idOf(b) && on(a) === on(b);
    // Back where they were, so a spec restored in full has its revision again.
    entries.forEach((entry, index) => {
      if (removed.includes(String(on(entry))) && !list.some((item) => same(item, entry))) list.splice(Math.min(index, list.length), 0, structuredClone(entry));
    });
  }
  const beforeDars = Array.isArray(beforeSeed["dars"]) ? (beforeSeed["dars"] as unknown[]) : [];
  const darTargets = (dar: unknown): unknown[] => {
    const targets = asObject(dar)?.["on"];
    return Array.isArray(targets) ? targets : [];
  };
  if (!beforeDars.some((dar) => darTargets(dar).some((target) => removed.includes(String(target))))) return out;
  const dars = listOf(seed, "dars");
  for (const dar of beforeDars) {
    const object = asObject(dar);
    const targets = Array.isArray(object?.["on"]) ? (object["on"] as unknown[]) : [];
    const back = targets.filter((target) => removed.includes(String(target)));
    if (object === null || back.length === 0) continue;
    const existing = dars.map(asObject).find((item) => item?.["path"] === object["path"]);
    if (existing === undefined || existing === null) {
      dars.splice(Math.min(beforeDars.indexOf(dar), dars.length), 0, { ...structuredClone(object), on: back });
      continue;
    }
    const now = Array.isArray(existing["on"]) ? (existing["on"] as unknown[]) : [];
    existing["on"] = targets.filter((target) => now.includes(target) || back.includes(target)).concat(now.filter((target) => !targets.includes(target)));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// A network read from several files (store readSpec): each change goes to the file that declares
// what it changes. A new validator joins the network spec, as one that belongs to no app. A removal,
// and a party, user, or DAR adopted on a validator, go to the file that declares that validator. An
// app spec named by URL is never written: a change it would take is refused.

export interface FileChanges {
  // Every file, with its JSON as the changes leave it.
  files: SpecFile[];
  // The names of the files that changed.
  changed: string[];
  intents: Record<string, RunIntent>;
}

export interface ReadNetwork {
  spec: NetworkSpec;
  apps: readonly AppDef[];
  files: readonly SpecFile[];
}

function sourceName(app: AppDef): string {
  return app.source.kind === "url" ? app.source.url : app.source.path;
}

export function applyChangesToFiles(read: ReadNetwork, changes: NetworkChange[]): FileChanges {
  const network = read.files[0];
  if (network === undefined || apiVersionOf(network.raw) !== NETWORK_API_VERSION)
    throw new ServiceError("internal", "the network spec is not a sandtable/v2 file: the store reads no other");

  const raws = new Map<string, Json>();
  for (const file of read.files) {
    const object = asObject(file.raw);
    if (object === null) throw new ServiceError("invalid-spec", `${file.name} is not a JSON object`);
    raws.set(file.name, structuredClone(object));
  }
  const rawOf = (name: string): Json => {
    const raw = raws.get(name);
    if (raw === undefined) throw new ServiceError("internal", `${name} was not read`);
    return raw;
  };
  const sync = read.spec.units.find((unit) => unit.kind === "sv")?.id;
  // Each validator, by the file that declares it.
  const owners = new Map<string, string>();
  for (const unit of read.spec.units) {
    if (unit.kind !== "validator") continue;
    const app = read.apps.find((item) => item.validators.includes(unit.id));
    owners.set(unit.id, app === undefined ? network.name : sourceName(app));
  }
  const writable = (name: string, what: string): void => {
    if (read.files.find((file) => file.name === name)?.writable === false)
      throw new ServiceError(
        "invalid-request",
        `${what} is in ${name}, an app spec named by URL, which Sandtable never writes. Change it there, publish it, and give its new sha256 in sandtable.json`,
      );
  };
  // A path relative to sandtable.json, as relative to the app spec that takes it.
  const pathFor = (owner: string, path: string): string => {
    if (owner === network.name) return path;
    const from = posix.dirname(owner);
    const relative = posix.relative(from, posix.normalize(path));
    return relative.startsWith("..") ? relative : `./${relative}`;
  };

  const intents: Record<string, RunIntent> = {};
  for (const change of changes) {
    switch (change.op) {
      case "add-validator": {
        if (change.id === sync || owners.has(change.id)) throw new ServiceError("invalid-request", `a unit "${change.id}" already exists`);
        if (change.connects !== undefined && (change.connects.length !== 1 || change.connects[0] !== sync))
          throw new ServiceError("invalid-request", `every validator links to the network's one synchronizer, "${sync ?? "unknown"}"`);
        listOf(rawOf(network.name), "validators").push({ id: change.id });
        owners.set(change.id, network.name);
        break;
      }
      case "remove-unit": {
        if (change.id === sync) throw new ServiceError("invalid-request", `"${change.id}" is the sv unit, which founds the network and cannot be removed`);
        const owner = owners.get(change.id);
        if (owner === undefined) throw new ServiceError("invalid-request", `there is no unit "${change.id}" in the spec`);
        writable(owner, `validator "${change.id}"`);
        const raw = rawOf(owner);
        const validators = listOf(raw, "validators");
        const index = validators.findIndex((unit) => idOf(unit) === change.id);
        if (index === -1) throw new ServiceError("invalid-request", `${owner} does not list "${change.id}"`);
        if (owner !== network.name && validators.length === 1) {
          const app = read.apps.find((item) => sourceName(item) === owner)?.id ?? owner;
          throw new ServiceError(
            "invalid-request",
            `"${change.id}" is the only validator of app ${app}, and an app needs one. Remove the app from sandtable.json's apps instead`,
          );
        }
        validators.splice(index, 1);
        removeSeedOn(raw, change.id);
        owners.delete(change.id);
        break;
      }
      case "set-intent": {
        if (change.id !== sync && !owners.has(change.id)) throw new ServiceError("invalid-request", `there is no unit "${change.id}" in the spec`);
        if (change.intent === "offline" && change.id === sync) {
          throw new ServiceError(
            "invalid-request",
            `"${change.id}" is the sv unit, which cannot be taken offline: its participant, sequencer, and mediator are the synchronizer every validator connects to`,
          );
        }
        intents[change.id] = change.intent;
        break;
      }
      case "adopt-party": {
        const owner = owners.get(change.party.on) ?? network.name;
        writable(owner, `validator "${change.party.on}"`);
        adoptParty(rawOf(owner), change.party);
        break;
      }
      case "adopt-user": {
        const owner = owners.get(change.user.on) ?? network.name;
        writable(owner, `validator "${change.user.on}"`);
        adoptUser(rawOf(owner), change.user);
        break;
      }
      case "adopt-dar": {
        // Its validators may belong to several files: each takes the DAR for its own.
        const byOwner = new Map<string, string[]>();
        for (const target of change.dar.on) {
          const owner = owners.get(target) ?? network.name;
          byOwner.set(owner, [...(byOwner.get(owner) ?? []), target]);
        }
        for (const [owner, on] of byOwner) {
          writable(owner, `validator "${on[0] ?? ""}"`);
          adoptDar(rawOf(owner), { ...change.dar, path: pathFor(owner, change.dar.path), on });
        }
        break;
      }
    }
  }
  const files = read.files.map((file) => ({ ...file, raw: raws.get(file.name) ?? file.raw }));
  const changed = read.files.filter((file) => canonicalJson(raws.get(file.name)) !== canonicalJson(file.raw)).map((file) => file.name);
  return { files, changed, intents };
}

// What a removal keeps to put back if its plan is cancelled: each file's JSON before the change.
export interface FilesBefore {
  files: { name: string; raw: unknown }[];
}

export function isFilesBefore(value: unknown): value is FilesBefore {
  const files = asObject(value)?.["files"];
  return Array.isArray(files) && files.every((file) => typeof asObject(file)?.["name"] === "string");
}

// The units a cancelled removal took put back, in each file that had them.
export function restoreRemovedInFiles(current: readonly SpecFile[], before: FilesBefore, removed: string[]): { files: SpecFile[]; changed: string[] } {
  const files = current.map((file) => {
    const earlier = before.files.find((item) => item.name === file.name);
    if (earlier === undefined || !file.writable) return file;
    // Only a file that declared a removed unit takes anything back.
    const listed = asObject(earlier.raw)?.["validators"];
    if (!Array.isArray(listed) || !listed.some((unit) => removed.includes(String(idOf(unit))))) return file;
    return { ...file, raw: restoreRemoved(file.raw, earlier.raw, removed, "validators") };
  });
  const changed = files.filter((file, index) => canonicalJson(file.raw) !== canonicalJson(current[index]?.raw)).map((file) => file.name);
  return { files, changed };
}
