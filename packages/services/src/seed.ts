// The seed as planning sees it (PLAN.md section 7.6). Unit kinds apply the seed and record each entry
// in `state.units[id].seed`. The planner decides whether a unit needs seeding by comparing the same
// keys and fingerprints: "party:<alias>" and "user:<id>" with the model's revisionOf of the entry,
// and "dar:<path>" with the DAR's sha256. The key holds the DAR's path as the spec writes it,
// relative to the spec's folder; steps read the file through StepContext.specDir.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { revisionOf, type NetworkSpec, type Problem, type UnitState } from "@sandtable/model";
import { mainPackageIdOf, sha256Hex } from "./dar.ts";
import { messageOf } from "./errors.ts";

export interface SeedInputs {
  // Unit id to seed key to the fingerprint the entry has now.
  wanted: Record<string, Record<string, string>>;
  // DAR path as the spec writes it, to what the lock records for it.
  dars: Record<string, { sha256: string; mainPackageId: string }>;
  problems: Problem[];
}

export async function seedInputs(spec: NetworkSpec, specDir: string): Promise<SeedInputs> {
  const inputs: SeedInputs = { wanted: {}, dars: {}, problems: [] };
  const want = (unit: string, key: string, fingerprint: string): void => {
    (inputs.wanted[unit] ??= {})[key] = fingerprint;
  };
  for (const party of spec.seed.parties) want(party.on, `party:${party.alias}`, await revisionOf(party));
  for (const user of spec.seed.users) want(user.on, `user:${user.id}`, await revisionOf(user));
  for (const [index, dar] of spec.seed.dars.entries()) {
    const path = resolve(specDir, dar.path);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(path));
    } catch (error) {
      inputs.problems.push({ path: `seed.dars.${index}.path`, message: `${dar.path} cannot be read: ${messageOf(error)}` });
      continue;
    }
    const sha256 = sha256Hex(bytes);
    for (const unit of dar.on) want(unit, `dar:${dar.path}`, sha256);
    try {
      inputs.dars[dar.path] = { sha256, mainPackageId: mainPackageIdOf(bytes) };
    } catch (error) {
      inputs.problems.push({ path: `seed.dars.${index}.path`, message: `the main package of ${dar.path} cannot be read: ${messageOf(error)}` });
    }
  }
  return inputs;
}

// Whether any entry the unit should have is missing, failed, or applied from another version.
export function seedPending(unit: UnitState | undefined, wanted: Record<string, string> | undefined): boolean {
  const entries = Object.entries(wanted ?? {});
  if (entries.length === 0) return false;
  if (unit === undefined) return true;
  return entries.some(([key, fingerprint]) => {
    const recorded = unit.seed[key];
    if (recorded === undefined || recorded.status !== "done" || recorded.fingerprint !== fingerprint) return true;
    return key.startsWith("party:") && unit.parties[key.slice("party:".length)] === undefined;
  });
}
