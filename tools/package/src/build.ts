// Builds Sandtable's npm package from the repository (PLAN.md section 18, phase A5). The repository
// keeps running from its TypeScript sources with no build step (decision 7); the package is a release
// artifact made from them, because Node strips types only outside node_modules.
//
// The package is the repository's runtime tree compiled in place: every runtime module at its own
// path, as .js (modules.ts), so the daemon, the CLI, and the MCP server still discover features by
// folder, and packages/install finds everything else by the same relative paths. Next to them: the
// web app and the documentation site, each built by Vite, the documentation's Markdown, the stack
// manifests, the presets, and the samples.
// `npm pack` turns the folder into the tarball.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { SAMPLES } from "@sandtable/install";
import { PACKAGE_BINS, PACKAGE_LEGAL_FILES, PACKAGE_NAME, packageManifest, packageReadme } from "./manifest.ts";
import { PackageError, compileGraph, type ModuleGraph, type Workspace } from "./modules.ts";
import { listPackageFiles, verifyPackage } from "./verify.ts";

const run = promisify(execFile);

export interface BuildOptions {
  // The repository.
  root: string;
  // The folder the package is written into, as package/, and packed into, as <name>-<version>.tgz.
  out: string;
  // A built web app, and a built documentation site, to take as they are, instead of building them
  // with Vite. For tests.
  webDist?: string | undefined;
  docsDist?: string | undefined;
  // Pack the folder with npm pack. Default true.
  pack?: boolean;
  // The package's name. Default PACKAGE_NAME.
  name?: string;
  log?: (line: string) => void;
}

export interface Tarball {
  path: string;
  bytes: number;
  unpackedBytes: number;
  files: string[];
}

export interface BuildResult {
  dir: string;
  version: string;
  files: string[];
  graph: ModuleGraph;
  dependencies: Record<string, string>;
  tarball: Tarball | null;
}

interface RootManifest {
  version: string;
  engines: Record<string, string>;
  workspaces: string[];
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  const data: unknown = JSON.parse(await readFile(path, "utf8"));
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new PackageError(`${path} is not a JSON object`);
  return data as Record<string, unknown>;
}

async function rootManifest(root: string): Promise<RootManifest> {
  const data = await readJson(join(root, "package.json"));
  const { version, engines, workspaces } = data;
  if (typeof version !== "string") throw new PackageError("the repository's package.json has no version");
  if (typeof engines !== "object" || engines === null) throw new PackageError("the repository's package.json has no engines");
  if (!Array.isArray(workspaces) || !workspaces.every((item) => typeof item === "string"))
    throw new PackageError("the repository's package.json has no workspaces");
  return { version, engines: engines as Record<string, string>, workspaces: workspaces as string[] };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// The target of an exports entry: a path, or the import or default condition.
function exportTarget(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (typeof entry === "object" && entry !== null) {
    const conditions = entry as Record<string, unknown>;
    return exportTarget(conditions["import"] ?? conditions["default"]);
  }
  return undefined;
}

// Every workspace the root's "<folder>/*" globs name, with what it exports and depends on.
async function readWorkspaces(root: string, globs: readonly string[]): Promise<{ workspaces: Map<string, Workspace>; dependencies: Map<string, Set<string>> }> {
  const workspaces = new Map<string, Workspace>();
  const dependencies = new Map<string, Set<string>>();
  for (const glob of globs) {
    const match = /^([\w.-]+)\/\*$/.exec(glob);
    if (match?.[1] === undefined) throw new PackageError(`the workspace pattern ${glob} is not <folder>/*`);
    const parent = match[1];
    for (const entry of (await readdir(join(root, parent), { withFileTypes: true })).filter((item) => item.isDirectory())) {
      const dir = `${parent}/${entry.name}`;
      if (!(await isFile(join(root, dir, "package.json")))) continue;
      const data = await readJson(join(root, dir, "package.json"));
      if (typeof data["name"] !== "string") continue;
      const exportsField = data["exports"];
      const exports: Record<string, string> = {};
      if (typeof exportsField === "string") exports["."] = exportsField;
      else if (typeof exportsField === "object" && exportsField !== null) {
        for (const [key, value] of Object.entries(exportsField)) {
          const target = exportTarget(value);
          if (target !== undefined) exports[key] = target;
        }
      }
      workspaces.set(data["name"], { name: data["name"], dir, exports });
      const listed = data["dependencies"];
      if (typeof listed === "object" && listed !== null)
        for (const [name, range] of Object.entries(listed))
          if (typeof range === "string") dependencies.set(name, (dependencies.get(name) ?? new Set()).add(range));
    }
  }
  return { workspaces, dependencies };
}

// The modules the package starts from: the commands' entries, the daemon `open` starts, the install
// module, and each feature's server/ and shared/ entry, which the daemon, the CLI, and the MCP server
// discover by folder.
async function entriesOf(root: string): Promise<string[]> {
  const entries = ["apps/cli/src/main.ts", "apps/daemon/src/main.ts", "apps/mcp/src/main.ts", "packages/install/src/index.ts"];
  const features = (await readdir(join(root, "features"), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  for (const name of features.sort())
    for (const area of ["server", "shared"]) {
      const entry = `features/${name}/${area}/index.ts`;
      if (await isFile(join(root, entry))) entries.push(entry);
    }
  return entries;
}

// Copies a folder's regular files, leaving out names that start with a dot and those `skip` names.
async function copyTree(from: string, to: string, skip: (name: string) => boolean = () => false): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || skip(entry.name)) continue;
    if (entry.isDirectory()) await copyTree(join(from, entry.name), join(to, entry.name), skip);
    else if (entry.isFile()) await copyFile(join(from, entry.name), join(to, entry.name));
  }
}

// The JSON files of a folder and its subfolders: stack manifests, the public networks' snapshots in
// stacks/networks/, presets. Folders whose names start with a dot are left out.
async function copyJson(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".")) await copyJson(join(from, entry.name), join(to, entry.name));
    else if (entry.isFile() && entry.name.endsWith(".json")) await copyFile(join(from, entry.name), join(to, entry.name));
  }
}

// The documentation's pages, as Markdown, at the same path as in the repository.
const DOCS_PAGES = join("docs", "site");

// The apps the package ships built: the web app the daemon serves, and the documentation site that
// `sandtable docs` opens, which renders docs/site.
const BROWSER_APPS = { web: "the web app", docs: "the documentation site" } as const;
type BrowserApp = keyof typeof BROWSER_APPS;

// Builds apps/<app> with Vite into `dist`. Source maps are left out of the package, and so is the
// comment that points at them.
async function buildApp(root: string, app: BrowserApp, dist: string, log: (line: string) => void): Promise<void> {
  const folder = join(root, "apps", app);
  // The app's own Vite, by the command its package.json names.
  const manifest = createRequire(join(folder, "package.json")).resolve("vite/package.json");
  const bin = (await readJson(manifest))["bin"] as Record<string, string> | undefined;
  if (bin?.["vite"] === undefined) throw new PackageError(`${manifest} names no vite command`);
  const vite = join(dirname(manifest), bin["vite"]);
  log(`Building ${BROWSER_APPS[app]} with Vite ...`);
  try {
    await run(process.execPath, [vite, "build", "--outDir", dist, "--emptyOutDir", "--logLevel", "warn"], { cwd: folder, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const failed = error as { stderr?: string; message: string };
    throw new PackageError(`${BROWSER_APPS[app]} did not build: ${failed.stderr?.trim() || failed.message}`);
  }
}

async function dropSourceMaps(dir: string): Promise<void> {
  for (const path of await listPackageFiles(dir)) {
    const file = join(dir, path);
    if (path.endsWith(".map")) await rm(file);
    else if (path.endsWith(".js") || path.endsWith(".css")) {
      const text = await readFile(file, "utf8");
      const without = text.replace(/\n?\/[/*]# sourceMappingURL=[^\n]*\s*$/, "\n");
      if (without !== text) await writeFile(file, without);
    }
  }
}

// The range of each package the compiled code imports, as the workspaces list it. One range each.
function dependencyRanges(externals: readonly string[], listed: ReadonlyMap<string, ReadonlySet<string>>): Record<string, string> {
  const ranges: Record<string, string> = {};
  for (const name of externals) {
    const found = [...(listed.get(name) ?? [])];
    if (found.length === 0) throw new PackageError(`the runtime code imports ${name}, but no workspace lists it in its dependencies`);
    if (found.length > 1) throw new PackageError(`the workspaces list ${name} as ${found.join(" and ")}: give it one version`);
    ranges[name] = found[0] as string;
  }
  return ranges;
}

// npm, on the PATH.
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

async function npmPack(dir: string, destination: string): Promise<Tarball> {
  let stdout: string;
  try {
    ({ stdout } = await run(NPM, ["pack", dir, "--pack-destination", destination, "--json", "--ignore-scripts"], {
      cwd: destination,
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === "win32",
    }));
  } catch (error) {
    const failed = error as { stderr?: string; message: string };
    throw new PackageError(`npm pack failed: ${failed.stderr?.trim() || failed.message}`);
  }
  const [packed] = JSON.parse(stdout) as { filename: string; size: number; unpackedSize: number; files: { path: string }[] }[];
  if (packed === undefined) throw new PackageError("npm pack said nothing about what it packed");
  return {
    path: join(destination, packed.filename),
    bytes: packed.size,
    unpackedBytes: packed.unpackedSize,
    files: packed.files.map((file) => file.path).sort(),
  };
}

// Clears what a previous build left, refusing a folder that holds anything else.
async function clearPackageDir(dir: string, name: string): Promise<void> {
  if (!(await isDirectory(dir))) return;
  const entries = await readdir(dir);
  if (entries.length === 0) return;
  let previous: unknown;
  try {
    previous = (await readJson(join(dir, "package.json")))["name"];
  } catch {
    previous = undefined;
  }
  if (previous !== name) throw new PackageError(`${dir} holds something other than a build of ${name}: choose another --out`);
  await rm(dir, { recursive: true });
}

export async function buildPackage(options: BuildOptions): Promise<BuildResult> {
  const log = options.log ?? (() => undefined);
  const root = resolve(options.root);
  const out = resolve(options.out);
  if (root === out || root.startsWith(`${out}${sep}`)) throw new PackageError(`--out ${out} holds the repository: choose a folder inside it, such as release/`);
  const name = options.name ?? PACKAGE_NAME;
  const dir = join(out, "package");
  const manifest = await rootManifest(root);
  const allowlist = await readJson(join(root, "dependency-allowlist.json"));
  const runtime = new Set((Array.isArray(allowlist["runtime"]) ? allowlist["runtime"] : []).map((entry: { name?: unknown }) => String(entry.name)));
  const { workspaces, dependencies: listed } = await readWorkspaces(root, manifest.workspaces);

  log(`Compiling the runtime modules of ${name} ${manifest.version} ...`);
  const graph = await compileGraph({ root, entries: await entriesOf(root), workspaces, allowedExternals: runtime });
  const dependencies = dependencyRanges(graph.externals, listed);

  // Everything is written into a new folder next to the package's, which takes its place once it is
  // complete and checked: a build that fails leaves the previous one as it was.
  await mkdir(out, { recursive: true });
  const staging = join(out, `.package-${randomBytes(4).toString("hex")}`);
  let files: string[];
  try {
    files = await writePackage(staging, {
      root,
      name,
      version: manifest.version,
      engines: manifest.engines,
      graph,
      dependencies,
      webDist: options.webDist,
      docsDist: options.docsDist,
      log,
    });
    await clearPackageDir(dir, name);
    await rename(staging, dir);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  log(`Wrote ${dir}: ${files.length} files, ${graph.modules.length} of them runtime modules.`);

  let tarball: Tarball | null = null;
  if (options.pack !== false) {
    log("Packing it with npm pack ...");
    tarball = await npmPack(dir, out);
    log(`Packed ${basename(tarball.path)}: ${tarball.files.length} files, ${tarball.bytes} bytes, ${tarball.unpackedBytes} unpacked.`);
  }
  return { dir, version: manifest.version, files, graph, dependencies, tarball };
}

interface WriteInput {
  root: string;
  name: string;
  version: string;
  engines: Record<string, string>;
  graph: ModuleGraph;
  dependencies: Record<string, string>;
  webDist: string | undefined;
  docsDist: string | undefined;
  log: (line: string) => void;
}

// Writes the package into `dir` and checks it. Its files.
async function writePackage(dir: string, input: WriteInput): Promise<string[]> {
  const { root } = input;
  for (const module of input.graph.modules) {
    const target = join(dir, module.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, module.code);
  }
  for (const path of Object.values(PACKAGE_BINS)) await chmod(join(dir, path), 0o755);

  for (const app of Object.keys(BROWSER_APPS) as BrowserApp[]) {
    const dist = join(dir, "apps", app, "dist");
    const given = app === "web" ? input.webDist : input.docsDist;
    if (given !== undefined) await copyTree(resolve(given), dist);
    else await buildApp(root, app, dist, input.log);
    await dropSourceMaps(dist);
  }

  // The documentation's Markdown and nav.json, which the MCP server's docs tools read.
  await copyTree(join(root, DOCS_PAGES), join(dir, DOCS_PAGES));
  await copyJson(join(root, "stacks"), join(dir, "stacks"));
  await copyJson(join(root, "presets"), join(dir, "presets"));
  for (const sample of SAMPLES) await copyTree(join(root, "samples", sample), join(dir, "samples", sample));

  const manifest = packageManifest({ name: input.name, version: input.version, dependencies: input.dependencies, engines: input.engines });
  await writeFile(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(dir, "README.md"), packageReadme(input.name));
  for (const file of PACKAGE_LEGAL_FILES) await copyFile(join(root, file), join(dir, file));

  const verified = await verifyPackage(dir, new Set(Object.keys(input.dependencies)));
  if (verified.problems.length > 0) throw new PackageError(`the package is not right:\n  ${verified.problems.join("\n  ")}`);
  return verified.files;
}
