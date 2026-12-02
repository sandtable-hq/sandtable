// The seed as planning sees it (PLAN.md section 7.6). Unit kinds apply the seed and record each entry
// in `state.units[id].seed`. The planner decides whether a unit needs seeding by comparing the same
// keys and fingerprints: "party:<alias>" and "user:<id>" with the model's revisionOf of the entry,
// "hosting:<alias>" on the party's own validator with the model's hostingRevision, for a party hosted
// beyond its own validator's defaults, and "dar:<key>" with the DAR's sha256. The key is the DAR's path as the spec writes it, relative to
// the spec's folder, or its URL (model darKeyOf); steps read the file, or the checked copy of a
// download, through StepContext.specDir (model darFileOf). A DAR whose spec entry gives a sha256 must
// have it.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { darFieldOf, darFileOf, darKeyOf, hostingRevision, isMultiHosted, revisionOf, type NetworkSpec, type Problem, type UnitState } from "@sandtable/model";
import { mainPackageIdOf, sha256Hex } from "./dar.ts";
import { messageOf } from "./errors.ts";

export interface SeedInputs {
  // Unit id to seed key to the fingerprint the entry has now.
  wanted: Record<string, Record<string, string>>;
  // DAR key (model darKeyOf), to what the lock records for it.
  dars: Record<string, { sha256: string; mainPackageId: string }>;
  problems: Problem[];
}

export async function seedInputs(spec: NetworkSpec, specDir: string): Promise<SeedInputs> {
  const inputs: SeedInputs = { wanted: {}, dars: {}, problems: [] };
  const want = (unit: string, key: string, fingerprint: string): void => {
    (inputs.wanted[unit] ??= {})[key] = fingerprint;
  };
  for (const party of spec.seed.parties) {
    want(party.on, `party:${party.alias}`, await revisionOf(party));
    if (isMultiHosted(party)) want(party.on, `hosting:${party.alias}`, await hostingRevision(party));
  }
  for (const user of spec.seed.users) want(user.on, `user:${user.id}`, await revisionOf(user));
  for (const [index, dar] of spec.seed.dars.entries()) {
    const key = darKeyOf(dar);
    const at = `seed.dars.${index}.${darFieldOf(dar)}`;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(resolve(specDir, darFileOf(dar))));
    } catch (error) {
      const message =
        "url" in dar && (error as NodeJS.ErrnoException).code === "ENOENT"
          ? `${key} has not been downloaded into the project's folder yet: sandtable start and sandtable check download it and check its sha256`
          : `${key} cannot be read: ${messageOf(error)}`;
      inputs.problems.push({ path: at, message });
      continue;
    }
    const sha256 = sha256Hex(bytes);
    if (dar.sha256 !== undefined && sha256 !== dar.sha256) {
      inputs.problems.push({ path: `seed.dars.${index}.sha256`, message: `${key} has sha256 ${sha256}, but the spec says ${dar.sha256}` });
      continue;
    }
    for (const unit of dar.on) want(unit, `dar:${key}`, sha256);
    try {
      inputs.dars[key] = { sha256, mainPackageId: mainPackageIdOf(bytes) };
    } catch (error) {
      inputs.problems.push({ path: at, message: `the main package of ${key} cannot be read: ${messageOf(error)}` });
    }
  }
  return inputs;
}

// Whether any entry the unit should have is missing, failed, or applied from another version, or a
// party of the spec that was hosted on other validators no longer is, and goes back to its own.
export function seedPending(unit: UnitState | undefined, wanted: Record<string, string> | undefined): boolean {
  const entries = Object.entries(wanted ?? {});
  if (entries.length === 0) return false;
  if (unit === undefined) return true;
  const unhosted = Object.keys(unit.seed).some(
    (key) => key.startsWith("hosting:") && wanted?.[key] === undefined && wanted?.[`party:${key.slice("hosting:".length)}`] !== undefined,
  );
  if (unhosted) return true;
  return entries.some(([key, fingerprint]) => {
    const recorded = unit.seed[key];
    if (recorded === undefined || recorded.status !== "done" || recorded.fingerprint !== fingerprint) return true;
    return key.startsWith("party:") && unit.parties[key.slice("party:".length)] === undefined;
  });
}
