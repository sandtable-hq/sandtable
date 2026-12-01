// Downloads (PLAN.md section 12: "Files named by URL carry a sha256 and are checked"). A file named by
// URL is fetched with a size limit and a timeout, checked against its sha256 before anything keeps
// it, and kept in the home's cache under its checksum, read-only. A second example that names the
// same bytes, or a second open, takes it from the cache, checked again. A file whose bytes differ
// from its sha256 is never written anywhere, and the error names both checksums.

import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDownloadUrl } from "@sandtable/model";
import { HomeError, messageOf } from "./errors.ts";

// The part of `fetch` downloads use. The global `fetch` fits it.
export type FetchLike = (url: string, init: { signal: AbortSignal; redirect: "follow" }) => Promise<Response>;

export interface FetchOptions {
  fetch?: FetchLike;
  // The most bytes taken. A larger answer is stopped as soon as it passes it.
  maxBytes: number;
  // Default 2 minutes.
  timeoutMs?: number;
  signal?: AbortSignal;
  // A file: URL is read from this machine. Only the spec itself may be named so.
  allowFile?: boolean;
}

export class DownloadError extends HomeError {
  constructor(message: string) {
    super(message);
    this.name = "DownloadError";
  }
}

export class ChecksumMismatch extends DownloadError {
  readonly url: string;
  readonly expected: string;
  readonly actual: string;
  constructor(url: string, expected: string, actual: string) {
    super(`${url} has sha256 ${actual}, but the spec says ${expected}. Nothing of it was kept`);
    this.name = "ChecksumMismatch";
    this.url = url;
    this.expected = expected;
    this.actual = actual;
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

// The bytes at the URL, at most `maxBytes` of them.
export async function fetchLimited(url: string, options: FetchOptions): Promise<Uint8Array> {
  if (url.startsWith("file:")) {
    if (options.allowFile !== true) throw new DownloadError(`${url} is a file URL: a spec names its files by https URL`);
    let path: string;
    try {
      path = fileURLToPath(url);
    } catch {
      throw new DownloadError(`${url} is not a file URL of this machine`);
    }
    try {
      const info = await stat(path);
      if (!info.isFile()) throw new DownloadError(`${path} is not a file`);
      if (info.size > options.maxBytes) throw new DownloadError(`${path} is larger than ${sizeText(options.maxBytes)}`);
      return new Uint8Array(await readFile(path));
    } catch (error) {
      if (error instanceof DownloadError) throw error;
      throw new DownloadError(`${path} cannot be read: ${messageOf(error)}`);
    }
  }
  if (!isDownloadUrl(url)) throw new DownloadError(`${url} is not an https URL, or an http URL on this machine`);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  const fetchImpl: FetchLike = options.fetch ?? ((target, init) => fetch(target, init));
  let response: Response;
  try {
    response = await fetchImpl(url, { signal, redirect: "follow" });
  } catch (error) {
    if (timeout.aborted) throw new DownloadError(`${url} did not answer within ${Math.round(timeoutMs / 1000)} seconds`);
    throw new DownloadError(`${url} cannot be fetched: ${messageOf((error as { cause?: unknown }).cause ?? error)}`);
  }
  // A redirect may lead elsewhere; it must still be https, or this machine.
  if (response.url !== "" && response.url !== url && !isDownloadUrl(response.url)) {
    await response.body?.cancel();
    throw new DownloadError(`${url} redirects to ${response.url}, which is neither https nor this machine`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new DownloadError(`${url} answered HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > options.maxBytes) {
    await response.body?.cancel();
    throw new DownloadError(`${url} is ${sizeText(declared)}, more than the ${sizeText(options.maxBytes)} Sandtable takes`);
  }
  if (response.body === null) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new DownloadError(`${url} is larger than the ${sizeText(options.maxBytes)} Sandtable takes`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof DownloadError) throw error;
    if (timeout.aborted) throw new DownloadError(`${url} did not finish within ${Math.round(timeoutMs / 1000)} seconds`);
    throw new DownloadError(`${url} stopped before its end: ${messageOf(error)}`);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

export interface CacheOptions extends Omit<FetchOptions, "allowFile"> {
  // <home>/cache/sha256
  cacheDir: string;
  // Each thing it does, for the person.
  say?: (line: string) => void;
}

// The file's bytes, checked against `sha256`: from the cache when it holds them, from the URL
// otherwise, and then kept in the cache.
export async function cachedDownload(url: string, sha256: string, options: CacheOptions): Promise<{ bytes: Uint8Array; from: "cache" | "network" }> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new DownloadError(`${sha256} is not a sha256`);
  const cached = join(options.cacheDir, sha256);
  try {
    const bytes = new Uint8Array(await readFile(cached));
    if (sha256Hex(bytes) === sha256) return { bytes, from: "cache" };
    // A cached file that is not what its name says was damaged: fetch it again.
    await unlink(cached).catch(() => undefined);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") options.say?.(`The cached copy of ${url} cannot be read (${messageOf(error)}): fetching it again`);
  }
  options.say?.(`Downloading ${url}`);
  const bytes = await fetchLimited(url, options);
  const actual = sha256Hex(bytes);
  if (actual !== sha256) throw new ChecksumMismatch(url, sha256, actual);
  await mkdir(options.cacheDir, { recursive: true });
  await writeVerified(cached, bytes);
  return { bytes, from: "network" };
}

// Writes the bytes next to the target and renames them over it, read-only, so a reader sees the old
// file or the new one, never part of one.
export async function writeVerified(target: string, bytes: Uint8Array, mode = 0o444): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await chmod(temporary, mode);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
