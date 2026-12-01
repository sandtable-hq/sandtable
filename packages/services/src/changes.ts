// Changes the UI and CLI make (model plan.ts NetworkChange), written into the spec as the developer
// wrote it. Run intents are not in the spec (PLAN.md section 7.2): they are returned separately and
// recorded in state by the plan.

import { canonicalJson, type NetworkChange, type RunIntent } from "@sandtable/model";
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
      case "adopt-party": {
        const parties = listOf(seedOf(raw), "parties");
        if (parties.some((party) => asObject(party)?.["alias"] === change.party.alias)) {
          throw new ServiceError("invalid-request", `the seed already declares a party "${change.party.alias}"`);
        }
        parties.push(change.party);
        break;
      }
      case "adopt-user": {
        // A user the seed already declares on the same unit gets the change's rights merged into its
        // entry, each right once, and the change's primary party, when it names one.
        const users = listOf(seedOf(raw), "users");
        const existing = users.map(asObject).find((user) => user?.["id"] === change.user.id && user?.["on"] === change.user.on);
        if (existing === undefined || existing === null) {
          users.push(change.user);
          break;
        }
        const rights = Array.isArray(existing["rights"]) ? (existing["rights"] as unknown[]) : [];
        const held = new Set(rights.map((right) => canonicalJson(right)));
        const merged = [...rights];
        for (const right of change.user.rights) {
          const key = canonicalJson(right);
          if (held.has(key)) continue;
          held.add(key);
          merged.push(right);
        }
        existing["rights"] = merged;
        if (change.user.primaryParty !== undefined) existing["primaryParty"] = change.user.primaryParty;
        break;
      }
      case "adopt-dar": {
        // A DAR the seed already lists gets the new targets added to its entry.
        const dars = listOf(seedOf(raw), "dars");
        const existing = dars.map(asObject).find((dar) => dar?.["path"] === change.dar.path);
        if (existing === undefined || existing === null) {
          dars.push(change.dar);
          break;
        }
        const targets = Array.isArray(existing["on"]) ? (existing["on"] as unknown[]) : [];
        existing["on"] = [...targets, ...change.dar.on.filter((target) => !targets.includes(target))];
        break;
      }
    }
  }
  return { raw, intents };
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
// current spec is kept.
export function restoreRemoved(current: unknown, before: unknown, removed: string[]): Json {
  const source = asObject(before);
  const out = structuredClone(asObject(current));
  if (source === null || out === null) throw new ServiceError("internal", "the spec to restore is not a JSON object");
  const units = listOf(out, "units");
  const beforeUnits = Array.isArray(source["units"]) ? (source["units"] as unknown[]) : [];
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
    const list = listOf(seed, key);
    const same = (a: unknown, b: unknown): boolean =>
      key === "parties" ? asObject(a)?.["alias"] === asObject(b)?.["alias"] : idOf(a) === idOf(b) && on(a) === on(b);
    // Back where they were, so a spec restored in full has its revision again.
    entries.forEach((entry, index) => {
      if (removed.includes(String(on(entry))) && !list.some((item) => same(item, entry))) list.splice(Math.min(index, list.length), 0, structuredClone(entry));
    });
  }
  const dars = listOf(seed, "dars");
  const beforeDars = Array.isArray(beforeSeed["dars"]) ? (beforeSeed["dars"] as unknown[]) : [];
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
