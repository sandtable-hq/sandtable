// The review (PLAN.md section 12, "Examples are code"): what an example brings, read from its spec and
// the files the spec names, and the fingerprint that approving it records. The fingerprint covers the
// spec, every DAR, every file of every UI folder, and the guide, so a change to any of them needs
// approval again.
//
// The spec enters the fingerprint as its revision, the hash of the parsed spec, so reformatting the
// file changes nothing, and any change to what it says does.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  appsOf,
  canonicalJson,
  darFieldOf,
  darFileOf,
  darKeyOf,
  DOWNLOADS_DIR,
  guideFileOf,
  guideNameOf,
  revisionOf,
  uiArchiveOf,
  uiDirOf,
  type NetworkSpec,
  type Problem,
  type SpecRight,
} from "@sandtable/model";
import type { ApprovalInfo, Review, ReviewApp, ReviewDar, ReviewGuide, ReviewUser } from "../shared/types.ts";
import { FileProblem, mainPackageOf, sha256Hex, walkUi, type HashCache, type UiFile } from "./files.ts";
import type { TrustStore } from "./trust.ts";

// What the fingerprint is made of: one entry per input, keyed by what it is, to its hash.
//   spec              the spec's revision, which holds every URL and sha256 it names
//   dar:<path>        a DAR, by its path in the spec, or its URL (model darKeyOf)
//   ui:<dir>/<file>   a file of a UI folder, by the folder as the spec writes it, or the folder its
//                     archive is unpacked into (model uiDirOf)
//   guide:<path>      the guide, by its path or its URL
//
// A file named by URL is read from its checked copy in the example's folder. A file whose spec entry
// gives a sha256 must have it, or it is a problem.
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
  // A file of an unpacked archive: .sandtable/_downloads/<sha256>/app.js.
  if (kind === "ui" && path.startsWith(`${DOWNLOADS_DIR}/`)) return `UI file ${path.split("/").slice(3).join("/")} of an archive`;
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

// Where the approval of the example stands, against the approval on record.
export function approvalFrom(store: Pick<TrustStore, "trust" | "problem">, example: Pick<Example, "fingerprint" | "entries">): ApprovalInfo {
  const problem = store.problem;
  const trust = store.trust;
  const base = { fingerprint: example.fingerprint, approvedAt: trust?.approvedAt ?? null, approvedFingerprint: trust?.fingerprint ?? null };
  if (problem !== null) return { ...base, state: "unknown", changed: [], problem };
  if (trust === null) return { ...base, state: "not-approved", changed: [], problem: null };
  if (example.fingerprint !== null && example.fingerprint === trust.fingerprint) return { ...base, state: "approved", changed: [], problem: null };
  return { ...base, state: "changed", changed: changedEntries(trust.entries, example.entries), problem: null };
}

// A DAR's main package by its sha256: the bytes never change under one.
const packages = new Map<string, ReturnType<typeof mainPackageOf>>();
async function mainPackageCached(file: string, sha256: string, shown: string): Promise<ReturnType<typeof mainPackageOf>> {
  if (!packages.has(sha256)) packages.set(sha256, mainPackageOf(new Uint8Array(await readFile(file)), shown));
  return packages.get(sha256) ?? null;
}

// What a review says of a file named by URL whose checked copy is not in the example's folder.
function notDownloaded(url: string): string {
  return `${url} has not been downloaded yet: open the example with sandtable open, which downloads it and checks its sha256`;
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
    const key = darKeyOf(dar);
    const url = "url" in dar ? dar.url : null;
    const file = join(specDir, darFileOf(dar));
    const row: ReviewDar = { path: key, url, expectedSha256: dar.sha256 ?? null, on: [...dar.on], sha256: null, bytes: null, mainPackage: null, problem: null };
    try {
      const hashed = await cache.hash(file, key, url === null ? undefined : notDownloaded(key));
      row.sha256 = hashed.sha256;
      row.bytes = hashed.bytes;
      entries[`dar:${key}`] = hashed.sha256;
      if (dar.sha256 !== undefined && hashed.sha256 !== dar.sha256)
        throw new FileProblem(`${key} has sha256 ${hashed.sha256}, but the spec says ${dar.sha256}`);
      row.mainPackage = await mainPackageCached(file, hashed.sha256, key);
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      row.problem = error.message;
      problems.push({
        path: `seed.dars.${index}.${row.sha256 !== null && dar.sha256 !== undefined && row.sha256 !== dar.sha256 ? "sha256" : darFieldOf(dar)}`,
        message: error.message,
      });
    }
    dars.push(row);
  }

  const apps: ReviewApp[] = [];
  const ui: Record<string, UiFile[]> = {};
  for (const [index, app] of appsOf(spec).entries()) {
    const dir = uiDirOf(app);
    const archive = uiArchiveOf(app);
    const at = archive === null ? `apps.${index}.ui.dir` : `apps.${index}.ui.archive`;
    const row: ReviewApp = {
      id: app.id,
      title: app.title ?? app.id,
      uiDir: dir,
      archive: archive === null ? null : { ...archive },
      files: null,
      bytes: null,
      links: 0,
      on: [...app.on],
      users: [...app.users],
    };
    try {
      const folder = await walkUi(
        join(specDir, dir),
        archive === null ? folderKey(dir) : archive.url,
        cache,
        archive === null ? undefined : notDownloaded(archive.url),
      );
      row.files = folder.files.length;
      row.bytes = folder.files.reduce((sum, file) => sum + file.bytes, 0);
      row.links = folder.links;
      ui[app.id] = folder.files;
      for (const file of folder.files) entries[uiKey(dir, file.path)] = file.sha256;
      if (!folder.hasIndex)
        problems.push({
          path: at,
          message:
            archive === null
              ? `${folderKey(dir)} has no index.html`
              : `the archive ${archive.url} has no index.html at its root: zip the files inside the UI folder, not the folder itself`,
        });
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      problems.push({ path: at, message: error.message });
    }
    apps.push(row);
  }

  let guide: ReviewGuide | null = null;
  const guideFile = guideFileOf(spec);
  const guideName = guideNameOf(spec);
  if (guideFile !== undefined && guideName !== undefined) {
    const url = guideFile === guideName ? null : guideName;
    const found: ReviewGuide = { path: guideName, url, sha256: null, bytes: null };
    guide = found;
    try {
      const hashed = await cache.hash(join(specDir, guideFile), guideName, url === null ? undefined : notDownloaded(url));
      found.sha256 = hashed.sha256;
      found.bytes = hashed.bytes;
      entries[`guide:${guideName}`] = hashed.sha256;
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
      problems.push({ path: url === null ? "guide" : "guide.url", message: error.message });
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
