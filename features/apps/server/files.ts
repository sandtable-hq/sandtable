// The files an example brings, read the way the review and the gateway need them: hashed, with a
// cache keyed by each file's size, modification time, and inode, so the gateway can ask "is this
// still what was approved?" often without reading every file again. Symbolic links are never
// followed: the walk counts them, and the gateway never serves them.

import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { ZipArchive, parseManifest } from "@sandtable/dar";

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// A folder of UI files may not be larger than this: an app's UI is built files, not a project
// folder with its dependencies.
export const UI_LIMITS = { files: 5_000, bytes: 256 * 1024 * 1024 };

export class FileProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileProblem";
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function reason(error: unknown, path: string, missing = `${path} does not exist`): string {
  const code = codeOf(error);
  if (code === "ENOENT") return missing;
  if (code === "EACCES" || code === "EPERM") return `${path} cannot be read: permission denied`;
  if (code === "EISDIR") return `${path} is a folder, not a file`;
  return `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`;
}

interface Hashed {
  key: string;
  sha256: string;
  bytes: number;
}

export class HashCache {
  readonly #entries = new Map<string, Hashed>();

  // The file's sha256 and size. Throws FileProblem when it is missing, is not a regular file, or
  // cannot be read. `shown` is the path to name in the problem, and `missing` what to say when there
  // is no file.
  async hash(path: string, shown = path, missing?: string): Promise<{ sha256: string; bytes: number }> {
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      throw new FileProblem(reason(error, shown, missing));
    }
    if (info.isSymbolicLink()) throw new FileProblem(`${shown} is a symbolic link: name the file itself`);
    if (!info.isFile()) throw new FileProblem(`${shown} is not a file`);
    const key = `${info.size}:${info.mtimeMs}:${info.ino}`;
    const known = this.#entries.get(path);
    if (known !== undefined && known.key === key) return { sha256: known.sha256, bytes: known.bytes };
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      throw new FileProblem(reason(error, shown));
    }
    const hashed = { key, sha256: sha256Hex(bytes), bytes: bytes.length };
    this.#entries.set(path, hashed);
    return { sha256: hashed.sha256, bytes: hashed.bytes };
  }
}

export interface UiFile {
  // Relative to the UI folder, with forward slashes.
  path: string;
  sha256: string;
  bytes: number;
}

export interface UiFolder {
  files: UiFile[];
  links: number;
  hasIndex: boolean;
}

// Every regular file under the folder, hashed, in path order. Throws FileProblem when the folder is
// missing, is not a folder, or is larger than UI_LIMITS. `missing` is what to say when it is missing.
export async function walkUi(root: string, shown: string, cache: HashCache, missing?: string): Promise<UiFolder> {
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    throw new FileProblem(reason(error, shown, missing));
  }
  if (!info.isDirectory()) throw new FileProblem(`${shown} is not a folder`);
  const files: UiFile[] = [];
  let links = 0;
  let total = 0;
  const visit = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      throw new FileProblem(reason(error, join(shown, relative(root, dir))));
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) links++;
      else if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        if (files.length >= UI_LIMITS.files) throw new FileProblem(`${shown} holds more than ${UI_LIMITS.files} files: point ui.dir at the built files only`);
        const rel = relative(root, path).split(sep).join("/");
        const hashed = await cache.hash(path, `${shown}/${rel}`);
        total += hashed.bytes;
        if (total > UI_LIMITS.bytes)
          throw new FileProblem(`${shown} holds more than ${UI_LIMITS.bytes / (1024 * 1024)} MiB: point ui.dir at the built files only`);
        files.push({ path: rel, sha256: hashed.sha256, bytes: hashed.bytes });
      }
    }
  };
  await visit(root);
  return { files, links, hasIndex: files.some((file) => file.path === "index.html") };
}

// "splice-util-0.1.0" -> name "splice-util", version "0.1.0", as damlc writes a DAR's Name.
export function splitPackageName(name: string): { name: string; version: string | null } {
  const match = /^(.+)-(\d+(?:\.\d+)*)$/.exec(name);
  return match?.[1] !== undefined && match[2] !== undefined ? { name: match[1], version: match[2] } : { name, version: null };
}

// The main package a DAR's manifest names: its name and version from `Name`, and its package id from
// the main DALF's file name. Null when the manifest names none. Throws FileProblem when the bytes are
// not a DAR.
export function mainPackageOf(bytes: Uint8Array, shown: string): { name: string; version: string | null; id: string | null } | null {
  let text: string;
  try {
    const zip = new ZipArchive(bytes);
    if (!zip.has("META-INF/MANIFEST.MF")) return null;
    text = new TextDecoder().decode(zip.read("META-INF/MANIFEST.MF"));
  } catch (error) {
    throw new FileProblem(`${shown} is not a DAR: ${error instanceof Error ? error.message : String(error)}`);
  }
  let manifest;
  try {
    manifest = parseManifest(text);
  } catch (error) {
    throw new FileProblem(`${shown} has a manifest that cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const id = /-([0-9a-f]{64})\.dalf$/.exec(manifest.mainDalf ?? "")?.[1] ?? null;
  if (manifest.name === null) return id === null ? null : { name: "(unnamed)", version: null, id };
  return { ...splitPackageName(manifest.name), id };
}

// The file a request path names inside the folder, or null when it would leave the folder, names a
// symbolic link on the way, or is not a regular file. `realRoot` is the folder's real path.
export async function fileInside(realRoot: string, relativePath: string): Promise<string | null> {
  if (relativePath.includes("\0")) return null;
  const parts = relativePath.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === ".." || part.includes("\\"))) return null;
  const target = join(realRoot, ...parts);
  if (target !== realRoot && !target.startsWith(`${realRoot}${sep}`)) return null;
  try {
    // Any symbolic link on the way makes the real path differ.
    if ((await realpath(target)) !== target) return null;
    return (await lstat(target)).isFile() ? target : null;
  } catch {
    return null;
  }
}

// The folder's real path, or null when it does not exist.
export async function realFolder(path: string): Promise<string | null> {
  try {
    const real = await realpath(path);
    return (await lstat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

// Replaces a file of the network's state folder whole, owner-only: the text goes to a new file next to
// it, which then takes its name, so a crash leaves the old file or the new one, never half of one.
export async function replaceFile(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    // The process umask may have narrowed the mode given to writeFile.
    await chmod(temporary, 0o600);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
