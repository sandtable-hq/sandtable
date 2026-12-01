// Watch mode's view of the author's files: which Daml project builds a seed DAR, what its daml.yaml
// says, what the DAR on disk holds, and the one edit watch mode ever makes to the project, a new patch
// version, on request.
//
// Finding the project needs no change to the spec: for a seed DAR given by a path, the project is the
// nearest folder at or above the DAR, inside the spec's folder, whose daml.yaml names the same package
// as the DAR's main package. Builds write back to the DAR's own path, so the spec stays as it is.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { NetworkSpec } from "@sandtable/model";
import { MANIFEST, parseManifest, ZipArchive } from "@sandtable/dar";
import { bumpPatch, splitNameVersion, type DamlProject, type WatchPackage } from "../shared/watch.ts";
import { errorText } from "./context.ts";

// ---------------------------------------------------------------------------------------------
// daml.yaml

export interface DamlYaml {
  name: string | null;
  version: string | null;
  sdkVersion: string | null;
  source: string | null;
}

// The top-level scalar fields of a daml.yaml that watch mode needs. Not a YAML parser: it reads
// `key: value` lines that start at the first column, with an optional comment after the value, and
// single- or double-quoted values. Lists and nested maps, such as `dependencies`, are skipped.
export function parseDamlYaml(text: string): DamlYaml {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z][\w-]*)[ \t]*:(.*)$/.exec(line);
    if (!match?.[1]) continue;
    const value = scalarOf(match[2] ?? "");
    if (value !== null && !fields.has(match[1])) fields.set(match[1], value);
  }
  return {
    name: fields.get("name") ?? null,
    version: fields.get("version") ?? null,
    sdkVersion: fields.get("sdk-version") ?? null,
    source: fields.get("source") ?? null,
  };
}

function scalarOf(raw: string): string | null {
  const text = raw.trim();
  if (text === "" || text.startsWith("#")) return null;
  if (text.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"/.exec(text);
    return match?.[1] === undefined ? null : match[1].replace(/\\(.)/g, "$1");
  }
  if (text.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'/.exec(text);
    return match?.[1] === undefined ? null : match[1].replace(/''/g, "'");
  }
  // A comment starts at a # after whitespace.
  return text.replace(/\s+#.*$/, "").trim() || null;
}

export class VersionEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionEditError";
  }
}

// daml.yaml with its version changed to the next patch version, and nothing else changed: the line's
// quotes and comment, every other line, and the line endings stay as they are.
export function withNextVersion(text: string): { text: string; from: string; to: string } {
  const lines = text.split(/(\r?\n)/);
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index] ?? "";
    const match = /^(version[ \t]*:[ \t]*)(["']?)([^"'#\s]*)\2([ \t]*(?:#.*)?)$/.exec(line);
    if (match === null) {
      if (/^version[ \t]*:/.test(line))
        throw new VersionEditError(`daml.yaml's version line is not one Sandtable can change: ${line.trim()}. Change it by hand`);
      continue;
    }
    const [, prefix = "", quote = "", from = "", rest = ""] = match;
    const to = bumpPatch(from);
    if (to === null)
      throw new VersionEditError(
        `daml.yaml's version is ${from || "empty"}, not numbers and dots, so Sandtable does not know its next patch version. Change it by hand`,
      );
    lines[index] = `${prefix}${quote}${to}${quote}${rest}`;
    return { text: lines.join(""), from, to };
  }
  throw new VersionEditError("daml.yaml has no version line. Add one, such as version: 0.1.0");
}

// Writes the next patch version into a project's daml.yaml, after checking that it still says
// `expected` when that is given. Probe, act, probe: it reads the file again to confirm the change.
export async function bumpVersion(yamlFile: string, expected?: string): Promise<{ from: string; to: string }> {
  const before = await readFile(yamlFile, "utf8");
  const current = parseDamlYaml(before).version;
  if (expected !== undefined && current !== expected)
    throw new VersionEditError(`daml.yaml says version ${current ?? "(none)"} now, not ${expected}. Nothing was changed`);
  const edited = withNextVersion(before);
  await writeFile(yamlFile, edited.text);
  const after = parseDamlYaml(await readFile(yamlFile, "utf8")).version;
  if (after !== edited.to) throw new VersionEditError(`daml.yaml says version ${after ?? "(none)"} after the change, not ${edited.to}. Look at the file`);
  return { from: edited.from, to: edited.to };
}

// ---------------------------------------------------------------------------------------------
// The DAR

export class DarReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DarReadError";
  }
}

// The main package of a DAR, from its manifest. damlc names the main package "<name>-<version>" and
// its archive "<name>-<version>-<package id>.dalf". The package id is left out when the archive's name
// does not carry it.
export function readDarPackage(bytes: Uint8Array): WatchPackage {
  let zip: ZipArchive;
  try {
    zip = new ZipArchive(bytes);
  } catch (error) {
    throw new DarReadError(`it is not a DAR: ${errorText(error)}`);
  }
  if (!zip.has(MANIFEST)) throw new DarReadError(`it has no ${MANIFEST}, so its main package is not known`);
  let name: string | null;
  let mainDalf: string | null;
  try {
    const manifest = parseManifest(new TextDecoder("utf-8", { fatal: true }).decode(zip.read(MANIFEST)));
    name = manifest.name;
    mainDalf = manifest.mainDalf;
  } catch (error) {
    throw new DarReadError(`its ${MANIFEST} cannot be read: ${errorText(error)}`);
  }
  if (name === null) throw new DarReadError(`its ${MANIFEST} names no package`);
  const split = splitNameVersion(name);
  if (split === null) throw new DarReadError(`its ${MANIFEST} names the package ${name}, which is not <name>-<version>`);
  const archive = mainDalf === null ? null : (mainDalf.split("/").pop() ?? null);
  const id = archive === null ? null : new RegExp(`^${escape(name)}-([0-9a-f]{64})\\.dalf$`).exec(archive);
  return { name: split.name, version: split.version, packageId: id?.[1] ?? null };
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------------------------
// Finding the project

// A seed DAR to watch: every seed entry with that path, with the validators they name together.
export interface SeedDar {
  // As the spec writes it, from the first entry with this file.
  dar: string;
  file: string;
  on: string[];
}

// The path of a seed DAR entry given by a path. Null for an entry without one, such as a DAR the spec
// names by URL, which is a downloaded copy with no Daml project to watch. Read without assuming the
// entry has a `path` field, so it holds whichever forms the spec's DAR entries take.
export function seedDarPath(entry: object): string | null {
  const path = "path" in entry ? entry.path : undefined;
  return typeof path === "string" && path !== "" ? path : null;
}

// Watch mode watches the seed DARs given by a path only.
export function seedDarsOf(spec: NetworkSpec, specDir: string): SeedDar[] {
  const byFile = new Map<string, SeedDar>();
  for (const entry of spec.seed.dars) {
    const path = seedDarPath(entry);
    if (path === null) continue;
    const file = resolve(specDir, path);
    const found = byFile.get(file);
    if (found === undefined) byFile.set(file, { dar: path, file, on: [...entry.on] });
    else found.on = [...new Set([...found.on, ...entry.on])];
  }
  return [...byFile.values()];
}

export interface FoundProject {
  // Absolute paths.
  dir: string;
  yamlFile: string;
  name: string;
  version: string | null;
  sdkVersion: string | null;
  // Relative to the project's folder, without "./" or a trailing slash. "." for the whole folder.
  source: string;
}

export type Discovery = { found: true; project: FoundProject; current: WatchPackage | null } | { found: false; problem: string; current: WatchPackage | null };

// Inside `dir`, or `dir` itself.
function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// A path relative to the spec's folder, as "./daml", or "." for the folder itself.
export function specRelative(specDir: string, path: string): string {
  const rel = relative(specDir, path).split(sep).join("/");
  return rel === "" ? "." : `./${rel}`;
}

export function normalizeSource(source: string | null): string {
  if (source === null) return ".";
  let text = source
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  // A source that is one file: its folder holds the modules it imports.
  if (text.endsWith(".daml")) text = text.includes("/") ? text.slice(0, text.lastIndexOf("/")) : "";
  return text === "" || text === "." ? "." : text;
}

export async function findProject(seed: SeedDar, specDir: string): Promise<Discovery> {
  const at = specRelative(specDir, dirname(seed.file));
  if (!inside(specDir, seed.file)) {
    return { found: false, problem: `${seed.dar} is outside the spec's folder, so watch mode does not look for its Daml project`, current: null };
  }
  let current: WatchPackage | null = null;
  let unreadable: string | null = null;
  try {
    current = readDarPackage(new Uint8Array(await readFile(seed.file)));
  } catch (error) {
    unreadable = error instanceof DarReadError ? error.message : `it cannot be read: ${errorText(error)}`;
  }
  // Before its first build the DAR may not exist yet: dpm names its output <name>-<version>.dar.
  const wanted = current?.name ?? splitNameVersion(basename(seed.file).replace(/\.dar$/i, ""))?.name ?? null;
  if (wanted === null) {
    return {
      found: false,
      problem: `${seed.dar} does not say which package it holds: ${unreadable ?? "its main package is not known"}, and its file name is not <name>-<version>.dar`,
      current,
    };
  }
  const others: string[] = [];
  for (let dir = dirname(seed.file); inside(specDir, dir); dir = dirname(dir)) {
    const yamlFile = join(dir, "daml.yaml");
    const text = await readFile(yamlFile, "utf8").catch(() => null);
    if (text !== null) {
      const yaml = parseDamlYaml(text);
      if (yaml.name === wanted) {
        return {
          found: true,
          project: { dir, yamlFile, name: yaml.name, version: yaml.version, sdkVersion: yaml.sdkVersion, source: normalizeSource(yaml.source) },
          current,
        };
      }
      others.push(`${specRelative(specDir, yamlFile)} names ${yaml.name ?? "no package"}`);
    }
    if (dir === specDir || dirname(dir) === dir) break;
  }
  const seen = others.length === 0 ? "" : ` (${others.join("; ")})`;
  return { found: false, problem: `No daml.yaml in ${at} or a folder above it, inside the spec's folder, names the package ${wanted}${seen}`, current };
}

export function projectAnswer(specDir: string, project: FoundProject): DamlProject {
  return { dir: specRelative(specDir, project.dir), name: project.name, version: project.version, sdkVersion: project.sdkVersion, source: project.source };
}

// Folders inside a project that hold Daml projects of their own, such as a test package: their
// changes are not the project's. Relative to the project, with forward slashes. Hidden folders and
// node_modules are skipped, and the search stops after `limit` folders.
export async function nestedProjects(dir: string, limit = 2000): Promise<string[]> {
  const found: string[] = [];
  const queue: string[] = [""];
  let visited = 0;
  while (queue.length > 0 && visited < limit) {
    const rel = queue.shift() ?? "";
    visited += 1;
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
    if (rel !== "" && entries.some((entry) => entry.isFile() && entry.name === "daml.yaml")) {
      found.push(rel);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
      queue.push(rel === "" ? entry.name : `${rel}/${entry.name}`);
    }
  }
  return found.sort();
}
