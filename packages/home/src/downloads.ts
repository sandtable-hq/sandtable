// The files a spec names by URL, put in its example's folder (model downloadsOf): each DAR and guide
// as a checked copy at `.sandtable/_downloads/<sha256>.<ext>`, and each UI archive unpacked into
// `.sandtable/_downloads/<sha256>/`. A copy already there with the right checksum is used as it is;
// an unpacked archive already there is used as it is, since the review fingerprints its files. The
// example's .sandtable folder is git-ignored, so none of this is ever committed with it.

import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadsOf, type DownloadKind, type NetworkSpec, type Problem, type SpecDownload } from "@sandtable/model";
import { ensureStateRoot } from "@sandtable/store";
import { cachedDownload, ChecksumMismatch, sha256Hex, writeVerified, type CacheOptions } from "./download.ts";
import { messageOf } from "./errors.ts";
import { unpackZip } from "./unzip.ts";

// The most bytes taken per kind: a DAR as the zip reader reads it, a UI archive as a UI folder may
// hold, a guide as the guide panel reads it (features/apps GUIDE_MAX_BYTES).
export const DOWNLOAD_LIMITS: Readonly<Record<DownloadKind, number>> = {
  dar: 256 * 1024 * 1024,
  "ui-archive": 256 * 1024 * 1024,
  guide: 512 * 1024,
};

const WHAT: Readonly<Record<DownloadKind, string>> = { dar: "DAR", "ui-archive": "UI archive", guide: "guide" };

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

async function exists(path: string): Promise<"file" | "folder" | "other" | null> {
  try {
    const info = await lstat(path);
    return info.isFile() ? "file" : info.isDirectory() ? "folder" : "other";
  } catch {
    return null;
  }
}

async function inPlace(item: SpecDownload, target: string): Promise<boolean> {
  const kind = await exists(target);
  if (item.kind === "ui-archive") return kind === "folder";
  if (kind !== "file") return false;
  try {
    return sha256Hex(new Uint8Array(await readFile(target))) === item.sha256;
  } catch {
    return false;
  }
}

// Puts every file the spec names by URL in the example's folder. Never throws for one file: each that
// cannot be put in place is a problem, and the rest are still tried.
export async function ensureDownloads(spec: Pick<NetworkSpec, "seed" | "apps" | "guide">, folder: string, options: DownloadsOptions): Promise<DownloadsResult> {
  const result: DownloadsResult = { fetched: [], cached: [], present: [], problems: [] };
  const items = downloadsOf(spec);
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
      if (item.kind === "ui-archive") {
        const unpacked = await unpackZip(got.bytes, target).catch((error: unknown) => {
          throw new Error(`the UI archive ${item.url} cannot be unpacked: ${messageOf(error)}`);
        });
        options.say?.(`Unpacked ${unpacked.files} file${unpacked.files === 1 ? "" : "s"} of ${item.url}`);
      } else await writeVerified(target, got.bytes);
      if (got.from === "network") options.say?.(`Checked the ${WHAT[item.kind]} against its sha256 ${item.sha256}`);
      (got.from === "network" ? result.fetched : result.cached).push(item);
    } catch (error) {
      result.problems.push({ path: `${item.at}.${error instanceof ChecksumMismatch ? "sha256" : "url"}`, message: messageOf(error) });
    }
  }
  return result;
}
