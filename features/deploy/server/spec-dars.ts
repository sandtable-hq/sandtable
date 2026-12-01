// The spec's DAR entries with their checksums, so a DAR uploaded through Sandtable can be
// matched to the entry that names it. Checksums come from the files themselves, cached by size and
// modification time, and the main package from the lock where it records one. The lock comes from
// the network service (NetworkService.lock), which reads sandtable.lock.json for the daemon that
// owns it.

import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { darFileOf, darKeyOf, type Lock, type NetworkSpec } from "@sandtable/model";
import { errorText } from "./context.ts";
import { sha256Of } from "./dar-store.ts";

export interface SpecDar {
  // As the spec writes it: its path, or its URL (model darKeyOf).
  path: string;
  on: string[];
  // Null when the file could not be read and the lock does not record it.
  sha256: string | null;
  mainPackageId: string | null;
}

export interface SpecDarIndex {
  dars: SpecDar[];
  notes: string[];
}

const hashes = new Map<string, { size: number; mtimeMs: number; sha256: string }>();

async function hashFile(file: string): Promise<string> {
  const info = await stat(file);
  if (!info.isFile()) throw new Error("not a file");
  const cached = hashes.get(file);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.sha256;
  const sha256 = sha256Of(await readFile(file));
  hashes.set(file, { size: info.size, mtimeMs: info.mtimeMs, sha256 });
  return sha256;
}

async function readLock(lock: () => Promise<Lock | null>): Promise<{ dars: Lock["dars"]; note: string | null }> {
  try {
    // No lock yet is normal before the first plan.
    return { dars: (await lock())?.dars ?? {}, note: null };
  } catch (error) {
    return { dars: {}, note: `The lock could not be read, so checksums come from the files only: ${errorText(error)}` };
  }
}

// `lock` is the network service's, ctx.network.lock.
export async function indexSpecDars(spec: NetworkSpec, specDir: string, lock: () => Promise<Lock | null>): Promise<SpecDarIndex> {
  const notes: string[] = [];
  const locked = await readLock(lock);
  if (locked.note !== null) notes.push(locked.note);
  const dars = await Promise.all(
    spec.seed.dars.map(async (entry): Promise<SpecDar> => {
      const key = darKeyOf(entry);
      const recorded = locked.dars[key];
      let sha256: string | null;
      try {
        sha256 = await hashFile(resolve(specDir, darFileOf(entry)));
      } catch (error) {
        sha256 = recorded?.sha256 ?? null;
        const fallback = sha256 === null ? "" : ", so the lock's checksum is used";
        notes.push(`${key} from the spec could not be read (${errorText(error)})${fallback}`);
      }
      // The lock's main package belongs to the bytes it recorded. Use it only for those bytes.
      const mainPackageId = recorded !== undefined && recorded.sha256 === sha256 ? recorded.mainPackageId : null;
      return { path: key, on: [...entry.on], sha256, mainPackageId };
    }),
  );
  return { dars, notes };
}

// The path a spec entry would use for a file: relative to the spec's directory, starting with "./",
// with forward slashes. Null when the file is outside the spec's directory.
export function specPathFor(specDir: string, file: string): string | null {
  const absolute = isAbsolute(file) ? file : resolve(specDir, file);
  const rel = relative(specDir, absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return `./${rel.split(sep).join("/")}`;
}

// The same as specPathFor, also for files outside the spec's directory, which get a path with "..".
export function specRelativePath(specDir: string, file: string): string {
  const inside = specPathFor(specDir, file);
  if (inside !== null) return inside;
  return relative(specDir, file).split(sep).join("/");
}

// Two spec paths name the same file.
export function samePath(specDir: string, a: string, b: string): boolean {
  return resolve(specDir, a) === resolve(specDir, b);
}
