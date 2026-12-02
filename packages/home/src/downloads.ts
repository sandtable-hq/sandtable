// The files a spec names by URL, put in its project's folder: each DAR (model downloadsOf) as a
// checked copy at `.sandtable/_downloads/<sha256>.dar`, and each app spec a v2 network spec names by
// URL (appSpecDownloadsOf) at `.sandtable/_downloads/<sha256>.app.json`. A copy already there with
// the right checksum is used as it is. The project's .sandtable folder is git-ignored, so none of this
// is ever committed with it.

import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadedPath, downloadsOf, type DownloadKind, type NetworkFile, type NetworkSpec, type Problem, type SpecDownload } from "@sandtable/model";
import { ensureStateRoot } from "@sandtable/store";
import { cachedDownload, ChecksumMismatch, sha256Hex, writeVerified, type CacheOptions } from "./download.ts";
import { messageOf } from "./errors.ts";

// The most bytes taken per kind: a DAR as the zip reader reads it, an app spec as a spec file.
export const DOWNLOAD_LIMITS: Readonly<Record<DownloadKind, number>> = { dar: 256 * 1024 * 1024, "app-spec": 1024 * 1024 };

const WHAT: Readonly<Record<DownloadKind, string>> = { dar: "DAR", "app-spec": "app spec" };

// The app specs a v2 network spec names by URL, as downloads. Their problems are at `apps.<n>`.
export function appSpecDownloadsOf(network: Pick<NetworkFile, "apps">): SpecDownload[] {
  return network.apps.flatMap((ref, index) =>
    "url" in ref ? [{ kind: "app-spec" as const, url: ref.url, sha256: ref.sha256, at: `apps.${index}`, local: downloadedPath("app-spec", ref.sha256) }] : [],
  );
}

export interface DownloadsResult {
  // Fetched now, or taken from the cache, and put in the folder.
  fetched: SpecDownload[];
  cached: SpecDownload[];
  // Already in the folder.
  present: SpecDownload[];
  // What could not be put in place, with its path in the spec: `<at>.sha256` for a checksum that
  // does not match, `<at>.url` for anything else.
  problems: Problem[];
}

export type DownloadsOptions = Omit<CacheOptions, "maxBytes">;

async function isFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function inPlace(item: SpecDownload, target: string): Promise<boolean> {
  if (!(await isFile(target))) return false;
  try {
    return sha256Hex(new Uint8Array(await readFile(target))) === item.sha256;
  } catch {
    return false;
  }
}

// Puts every DAR the spec names by URL in the project's folder. Never throws for one file: each that
// cannot be put in place is a problem, and the rest are still tried.
export async function ensureDownloads(spec: Pick<NetworkSpec, "seed">, folder: string, options: DownloadsOptions): Promise<DownloadsResult> {
  return ensureItems(downloadsOf(spec), folder, options);
}

// The same for the app specs a v2 network spec names by URL.
export async function ensureAppSpecs(network: Pick<NetworkFile, "apps">, folder: string, options: DownloadsOptions): Promise<DownloadsResult> {
  return ensureItems(appSpecDownloadsOf(network), folder, options);
}

async function ensureItems(items: readonly SpecDownload[], folder: string, options: DownloadsOptions): Promise<DownloadsResult> {
  const result: DownloadsResult = { fetched: [], cached: [], present: [], problems: [] };
  if (items.length === 0) return result;
  await ensureStateRoot(folder);
  for (const item of items) {
    const target = join(folder, item.local);
    if (await inPlace(item, target)) {
      result.present.push(item);
      continue;
    }
    try {
      const got = await cachedDownload(item.url, item.sha256, { ...options, maxBytes: DOWNLOAD_LIMITS[item.kind] });
      await writeVerified(target, got.bytes);
      if (got.from === "network") options.say?.(`Checked the ${WHAT[item.kind]} against its sha256 ${item.sha256}`);
      (got.from === "network" ? result.fetched : result.cached).push(item);
    } catch (error) {
      result.problems.push({ path: `${item.at}.${error instanceof ChecksumMismatch ? "sha256" : "url"}`, message: messageOf(error) });
    }
  }
  return result;
}
