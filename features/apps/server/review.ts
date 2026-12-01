// The review (PLAN.md section 12, "Examples are code"): what an example brings, read from its spec and
// the files the spec names, and the fingerprint that approving it records. The fingerprint covers the
// spec, every DAR, every file of every UI folder, and the guide, so a change to any of them needs
// approval again.
//
// The spec enters the fingerprint as its revision, the hash of the parsed spec, so reformatting the
// file changes nothing, and any change to what it says does.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appsOf, canonicalJson, revisionOf, type NetworkSpec, type Problem, type SpecRight } from "@sandtable/model";
import type { Review, ReviewApp, ReviewDar, ReviewGuide, ReviewUser } from "../shared/types.ts";
import { FileProblem, mainPackageOf, sha256Hex, walkUi, type HashCache, type UiFile } from "./files.ts";

// What the fingerprint is made of: one entry per input, keyed by what it is, to its hash.
//   spec              the spec's revision
//   dar:<path>        a DAR, by its path in the spec
//   ui:<dir>/<file>   a file of a UI folder, by the folder as the spec writes it
//   guide:<path>      the guide
export type Entries = Record<string, string>;

export interface Example {
  review: Omit<Review, "approval">;
  // Every input that could be read. Partial while the review has problems.
  entries: Entries;
  // Null while the review has problems: a file that cannot be read cannot be approved.
  fingerprint: string | null;
  // Each UI folder's files, by app id, for the gateway.
  ui: Record<string, UiFile[]>;
}

// "./ui/dist/" -> "ui/dist".
export function folderKey(dir: string): string {
  return dir.replace(/^(\.\/)+/, "").replace(/\/+$/, "") || ".";
}

export function uiKey(dir: string, file: string): string {
  const folder = folderKey(dir);
  return `ui:${folder === "." ? file : `${folder}/${file}`}`;
}

// How the review and the screen name an entry.
export function labelOf(key: string): string {
  if (key === "spec") return "the spec";
  const colon = key.indexOf(":");
  const kind = key.slice(0, colon);
  const path = key.slice(colon + 1);
  if (kind === "dar") return `DAR ${path}`;
  if (kind === "ui") return `UI file ${path}`;
  if (kind === "guide") return `guide ${path}`;
  return key;
}

export function fingerprintOf(entries: Entries): string {
  return sha256Hex(canonicalJson(entries));
}

// What differs between two sets of entries, as labels, in key order.
export function changedEntries(before: Entries, now: Entries): string[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort();
  return keys.filter((key) => before[key] !== now[key]).map(labelOf);
}

// A DAR's main package by its sha256: the bytes never change under one.
const packages = new Map<string, ReturnType<typeof mainPackageOf>>();
async function mainPackageCached(file: string, sha256: string, shown: string): Promise<ReturnType<typeof mainPackageOf>> {
  if (!packages.has(sha256)) packages.set(sha256, mainPackageOf(new Uint8Array(await readFile(file)), shown));
  return packages.get(sha256) ?? null;
}

export function rightText(right: SpecRight): string {
  if ("actAs" in right) return `act as ${right.actAs}`;
  if ("readAs" in right) return `read as ${right.readAs}`;
  if ("executeAs" in right) return `execute as ${right.executeAs}`;
  if ("actAsAnyParty" in right) return "act as any party";
  if ("readAsAnyParty" in right) return "read as any party";
  if ("executeAsAnyParty" in right) return "execute as any party";
  return "participant admin";
}

// Reads everything the spec names, relative to its folder. Never throws for a file: a file that
// cannot be read is a problem in the review.
export async function readExample(spec: NetworkSpec, specDir: string, cache: HashCache): Promise<Example> {
  const problems: Problem[] = [];
  const entries: Entries = { spec: await revisionOf(spec) };

  const dars: ReviewDar[] = [];
  for (const [index, dar] of spec.seed.dars.entries()) {
    const file = join(specDir, dar.path);
    const row: ReviewDar = { path: dar.path, on: [...dar.on], sha256: null, bytes: null, mainPackage: null, problem: null };
    try {
      const hashed = await cache.hash(file, dar.path);
      row.sha256 = hashed.sha256;
      row.bytes = hashed.bytes;
      entries[`dar:${dar.path}`] = hashed.sha256;
      row.mainPackage = await mainPackageCached(file, hashed.sha256, dar.path);
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      row.problem = error.message;
      problems.push({ path: `seed.dars.${index}.path`, message: error.message });
    }
    dars.push(row);
  }

  const apps: ReviewApp[] = [];
  const ui: Record<string, UiFile[]> = {};
  for (const [index, app] of appsOf(spec).entries()) {
    const row: ReviewApp = {
      id: app.id,
      title: app.title ?? app.id,
      uiDir: app.ui.dir,
      files: null,
      bytes: null,
      links: 0,
      on: [...app.on],
      users: [...app.users],
    };
    try {
      const folder = await walkUi(join(specDir, app.ui.dir), folderKey(app.ui.dir), cache);
      row.files = folder.files.length;
      row.bytes = folder.files.reduce((sum, file) => sum + file.bytes, 0);
      row.links = folder.links;
      ui[app.id] = folder.files;
      for (const file of folder.files) entries[uiKey(app.ui.dir, file.path)] = file.sha256;
      if (!folder.hasIndex) problems.push({ path: `apps.${index}.ui.dir`, message: `${folderKey(app.ui.dir)} has no index.html` });
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      problems.push({ path: `apps.${index}.ui.dir`, message: error.message });
    }
    apps.push(row);
  }

  let guide: ReviewGuide | null = null;
  if (spec.guide !== undefined) {
    guide = { path: spec.guide, sha256: null, bytes: null };
    try {
      const hashed = await cache.hash(join(specDir, spec.guide), spec.guide);
      guide.sha256 = hashed.sha256;
      guide.bytes = hashed.bytes;
      entries[`guide:${spec.guide}`] = hashed.sha256;
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      problems.push({ path: "guide", message: error.message });
    }
  }

  const users: ReviewUser[] = spec.seed.users.map((user) => ({
    id: user.id,
    on: user.on,
    rights: user.rights.map(rightText),
    primaryParty: user.primaryParty ?? null,
  }));
  const ok = problems.length === 0;
  return {
    review: {
      network: spec.name,
      units: spec.units.map((unit) => ({ id: unit.id, kind: unit.kind })),
      dars,
      apps,
      parties: spec.seed.parties.map((party) => ({ alias: party.alias, on: party.on })),
      users,
      guide,
      problems,
    },
    entries,
    fingerprint: ok ? fingerprintOf(entries) : null,
    ui,
  };
}
