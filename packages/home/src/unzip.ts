// Unpacking an app's UI archive into the example's folder, safely. The archive has already matched
// its sha256, which says only that it is the archive the author named, not that it is harmless. So:
//
// - every entry is a regular file or a folder: a symbolic link, or any other kind of file a Unix
//   tool recorded, refuses the whole archive;
// - every name stays inside the target: no absolute path, drive letter, backslash, "." or ".."
//   segment, or control character;
// - at most ARCHIVE_LIMITS.entries entries and ARCHIVE_LIMITS.bytes bytes unpacked, counted from the
//   archive's directory before anything is inflated, and each entry inflates to its stated size only
//   (packages/dar's ZipArchive checks the size and the CRC-32);
// - a name taken twice, also by case on a file system that ignores it, refuses the archive.
//
// Files are written into a new folder next to the target, read-only, which is renamed to the target
// once every entry is out. A refused archive leaves nothing behind.

import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ZipArchive, ZipError, unixModeOf, type ZipEntry } from "@sandtable/dar";
import { HomeError, messageOf } from "./errors.ts";

// The same limits as a UI folder of an example (features/apps UI_LIMITS).
export const ARCHIVE_LIMITS = { entries: 5_000, bytes: 256 * 1024 * 1024 };

export class UnsafeArchive extends HomeError {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeArchive";
  }
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

interface Planned {
  entry: ZipEntry;
  // The path inside the target, with forward slashes.
  path: string;
  folder: boolean;
}

// The entry's path inside the target, or why it cannot be one.
function safePath(name: string): string | { problem: string } {
  const path = name.replace(/\/+$/, "");
  if (path === "") return { problem: "has no name" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return { problem: "has a backslash or a control character in its name" };
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return { problem: "is an absolute path" };
  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === ".."))
    return { problem: "leaves the archive's folder, or has an empty or . segment" };
  return path;
}

function plan(zip: ZipArchive, limits: typeof ARCHIVE_LIMITS): Planned[] {
  if (zip.entries.length > limits.entries) throw new UnsafeArchive(`it holds ${zip.entries.length} entries, more than the ${limits.entries} Sandtable unpacks`);
  const total = zip.entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total > limits.bytes) throw new UnsafeArchive(`it unpacks to ${total} bytes, more than the ${limits.bytes / (1024 * 1024)} MiB Sandtable unpacks`);
  const seen = new Set<string>();
  const planned: Planned[] = [];
  for (const entry of zip.entries) {
    const path = safePath(entry.name);
    if (typeof path !== "string") throw new UnsafeArchive(`${JSON.stringify(entry.name)} ${path.problem}`);
    const mode = unixModeOf(entry);
    const type = mode === null ? 0 : mode & S_IFMT;
    if (type === S_IFLNK) throw new UnsafeArchive(`${path} is a symbolic link`);
    if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) throw new UnsafeArchive(`${path} is neither a file nor a folder`);
    const folder = entry.name.endsWith("/") || type === S_IFDIR;
    if (folder && entry.size > 0) throw new UnsafeArchive(`${path} is a folder with content of its own`);
    // Case-insensitive file systems would put two such names in one file.
    const key = path.toLowerCase();
    if (seen.has(key) && !folder) throw new UnsafeArchive(`${path} is in it twice`);
    seen.add(key);
    planned.push({ entry, path, folder });
  }
  return planned;
}

// Unpacks the archive into `target`, which must not exist yet. Throws UnsafeArchive, naming the
// entry, when the archive cannot be unpacked safely.
export async function unpackZip(bytes: Uint8Array, target: string, limits = ARCHIVE_LIMITS): Promise<{ files: number; bytes: number }> {
  let zip: ZipArchive;
  try {
    zip = new ZipArchive(bytes, { maxEntrySize: limits.bytes });
  } catch (error) {
    throw new UnsafeArchive(`it is not a zip archive Sandtable can read: ${messageOf(error)}`);
  }
  const planned = plan(zip, limits);
  const partial = `${target}.${randomBytes(6).toString("hex")}.partial`;
  let files = 0;
  let written = 0;
  try {
    await mkdir(partial, { recursive: true, mode: 0o755 });
    for (const item of planned) {
      const destination = join(partial, ...item.path.split("/"));
      let data: Uint8Array | null = null;
      if (!item.folder) {
        try {
          data = zip.readEntry(item.entry);
        } catch (error) {
          throw new UnsafeArchive(`${item.path} cannot be read: ${error instanceof ZipError ? error.message : messageOf(error)}`);
        }
      }
      try {
        if (data === null) {
          await mkdir(destination, { recursive: true, mode: 0o755 });
          continue;
        }
        await mkdir(join(destination, ".."), { recursive: true, mode: 0o755 });
        await writeFile(destination, data, { flag: "wx", mode: 0o444 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST" || code === "EISDIR" || code === "ENOTDIR")
          throw new UnsafeArchive(`${item.path} is in it twice, as a file and a folder or by case`);
        throw error;
      }
      if (data === null) continue;
      files++;
      written += data.length;
    }
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  return { files, bytes: written };
}
