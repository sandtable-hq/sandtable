// The stack cache (PLAN.md section 10.4, spike F1): a verified, read-only copy of every upstream
// file a stack manifest pins, at `<cacheRoot>/<stack id>/<path>`. Files are fetched from the
// release tag in the upstream repository, checked against their sha256 before they are written,
// and written atomically, so the cache never holds a file that does not match the manifest.

import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix } from "node:path";
import type { StackManifest } from "@sandtable/model";
import { mapLimit } from "./map-limit.ts";

export interface FetchResponse {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

// The part of `fetch` the cache uses. The global `fetch` fits it.
export type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<FetchResponse>;

export interface EnsureStackFilesOptions {
  fetch?: Fetch;
  signal?: AbortSignal | undefined;
  // Per file. Default 60 seconds.
  timeoutMs?: number;
  // Files read or fetched at once. Default 8.
  concurrency?: number;
}

export interface StackFilesResult {
  // Where the files are: `<cacheRoot>/<stack id>`. Compose's project directory points into it.
  dir: string;
  // Missing, now fetched.
  fetched: string[];
  // Present with the wrong content, now replaced by a verified copy.
  replaced: string[];
  // Present and verified. Their mode was set to read-only if it was not.
  verified: string[];
}

export type StackFileStatus = "ok" | "missing" | "mismatch" | "writable";

export interface StackFileCheck {
  file: string;
  status: StackFileStatus;
}

const READ_ONLY = 0o444;
const READ_ONLY_EXECUTABLE = 0o555;

export function stackCacheDir(manifest: StackManifest, cacheRoot: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(manifest.id) || manifest.id.includes(".."))
    throw new Error(`stack id ${JSON.stringify(manifest.id)} cannot name a directory`);
  return join(cacheRoot, manifest.id);
}

export function upstreamFileUrl(manifest: StackManifest, file: string): string {
  const { repository, tag, path } = manifest.upstream;
  const encode = (value: string): string => value.split("/").map(encodeURIComponent).join("/");
  return `https://raw.githubusercontent.com/${encode(repository)}/${encode(tag)}/${encode(path)}/${encode(file)}`;
}

// A manifest path is relative, normalized, and stays inside the stack's directory.
export function checkFilePath(file: string): void {
  const normalized = posix.normalize(file);
  if (file === "" || isAbsolute(file) || file.includes("\\") || normalized !== file || file.split("/").some((part) => part === ".." || part === ".")) {
    throw new Error(`upstream file path ${JSON.stringify(file)} must be a relative path inside the stack`);
  }
}

export function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function modeFor(entry: { executable?: boolean | undefined }): number {
  return entry.executable === true ? READ_ONLY_EXECUTABLE : READ_ONLY;
}

// Reads a cached file. Null when it is missing or is not a regular file.
export async function readCached(target: string): Promise<{ data: Buffer; mode: number } | null> {
  try {
    const info = await lstat(target);
    if (!info.isFile()) return null;
    return { data: await readFile(target), mode: info.mode & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Checks the cache without changing it.
export async function checkStackFiles(manifest: StackManifest, cacheRoot: string, options: { concurrency?: number } = {}): Promise<StackFileCheck[]> {
  const dir = stackCacheDir(manifest, cacheRoot);
  const files = Object.keys(manifest.upstreamFiles).sort();
  files.forEach(checkFilePath);
  return mapLimit(files, options.concurrency ?? 8, async (file): Promise<StackFileCheck> => {
    const entry = manifest.upstreamFiles[file];
    const cached = await readCached(join(dir, file));
    if (entry === undefined || cached === null) return { file, status: "missing" };
    if (sha256(cached.data) !== entry.sha256) return { file, status: "mismatch" };
    return { file, status: cached.mode === modeFor(entry) ? "ok" : "writable" };
  });
}

export async function ensureStackFiles(manifest: StackManifest, cacheRoot: string, options: EnsureStackFilesOptions = {}): Promise<StackFilesResult> {
  const dir = stackCacheDir(manifest, cacheRoot);
  const fetchFile: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 60_000;
  const files = Object.keys(manifest.upstreamFiles).sort();
  files.forEach(checkFilePath);
  const result: StackFilesResult = { dir, fetched: [], replaced: [], verified: [] };

  await mapLimit(files, options.concurrency ?? 8, async (file) => {
    options.signal?.throwIfAborted();
    const entry = manifest.upstreamFiles[file];
    if (entry === undefined) return;
    const target = join(dir, file);
    const mode = modeFor(entry);
    const cached = await readCached(target);
    if (cached !== null && sha256(cached.data) === entry.sha256) {
      if (cached.mode !== mode) await chmod(target, mode);
      result.verified.push(file);
      return;
    }
    const url = upstreamFileUrl(manifest, file);
    const signal = options.signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]);
    const response = await fetchFile(url, { signal });
    if (!response.ok) throw new Error(`fetching ${url} failed with HTTP ${response.status}`);
    const data = new Uint8Array(await response.arrayBuffer());
    const actual = sha256(data);
    if (actual !== entry.sha256) {
      throw new Error(
        `${url} has sha256 ${actual}, but the stack manifest pins ${entry.sha256}. Upstream changed under a pinned tag, or the download was altered. Nothing was written.`,
      );
    }
    await writeAtomically(target, data, mode);
    (cached === null ? result.fetched : result.replaced).push(file);
  });
  for (const list of [result.fetched, result.replaced, result.verified]) list.sort();
  return result;
}

// Writes next to the target and renames over it, so a reader sees the old file or the new one,
// never part of one.
export async function writeAtomically(target: string, data: Uint8Array, mode: number): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, data, { mode: 0o600, flag: "wx" });
    await chmod(temporary, mode);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
