// Examples that ship with Sandtable (PLAN.md section 18, phase A5). The folder that holds them is
// Sandtable's own, in the repository or the installed npm package (packages/install), and is never
// written to:
//
//   `sandtable open hello`        copies the hello example into the home, examples/hello, and opens
//                                 the copy (fetchExample). A copy made before is used as it is
//   `sandtable new <folder>`      copies the template into a folder of the person's
//
// A copy holds the example's regular files and folders, writable by the person, and leaves out every
// name that starts with a dot, such as a .sandtable state folder or Daml's .daml build output in a
// checkout. It is written into a new folder next to the target, which takes the target's name once
// every file is in, so a copy that fails leaves nothing behind.

import { randomBytes } from "node:crypto";
import { chmod, copyFile, constants, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { SPEC_FILE } from "@sandtable/store";
import { HomeError } from "./errors.ts";
import type { Source } from "./source.ts";

// Where the examples that ship with Sandtable are, and the names they are opened by.
export interface BundledExamples {
  dir: string;
  names: readonly string[];
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// The bundled example `text` names, or null. A file or folder of that name in `cwd` is what the person
// means, so it wins: `sandtable open hello` next to a folder named hello opens that folder.
export async function bundledSourceOf(text: string, cwd: string, bundled: BundledExamples): Promise<Extract<Source, { kind: "bundled" }> | null> {
  const name = text.trim();
  if (!bundled.names.includes(name) || (await exists(resolve(cwd, name)))) return null;
  const path = join(bundled.dir, name);
  if (!(await exists(join(path, SPEC_FILE)))) throw new HomeError(`The ${name} example that ships with Sandtable is missing from ${path}`);
  return { kind: "bundled", name, path, text: name };
}

// Copies `from` into `to`, which must not exist or be an empty folder: regular files and folders,
// leaving out names that start with a dot, each file readable and writable by the person. `prepare`
// runs on the finished copy before it takes its name, for a marker. Returns how many files it copied.
export async function copyExampleFiles(from: string, to: string, prepare?: (folder: string) => Promise<void>): Promise<number> {
  const target = resolve(to);
  let emptyFolder = false;
  try {
    const info = await lstat(target);
    if (!info.isDirectory() || (await readdir(target)).length > 0)
      throw new HomeError(`${target} already holds something. Choose a new folder, or an empty one`);
    emptyFolder = true;
  } catch (error) {
    if (error instanceof HomeError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(dirname(target), { recursive: true });
  const partial = join(dirname(target), `.${basename(target)}.partial-${randomBytes(4).toString("hex")}`);
  let files = 0;
  const walk = async (source: string, destination: string): Promise<void> => {
    await mkdir(destination);
    const entries = (await readdir(source, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(source, entry.name);
      if (entry.isDirectory()) await walk(path, join(destination, entry.name));
      else if (entry.isFile()) {
        const copy = join(destination, entry.name);
        await copyFile(path, copy, constants.COPYFILE_EXCL);
        // An installed package's files may be read-only; the copy is the person's to change.
        await chmod(copy, ((await lstat(path)).mode & 0o777) | 0o600);
        files++;
      }
    }
  };
  try {
    await walk(from, partial);
    await prepare?.(partial);
    if (emptyFolder) await rmdir(target);
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  return files;
}
