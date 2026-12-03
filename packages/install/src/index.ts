// @sandtable/install: where Sandtable's own files are (PLAN.md section 13, and section 18, phase A5).
//
// Sandtable runs from one of two trees laid out the same way:
//
//   a checkout    the repository, where Node runs the TypeScript sources
//   the package   the npm package tools/package builds, which holds the same runtime modules at the
//                 same paths, compiled to JavaScript, next to the built web app, the built docs
//                 site, stacks/, presets/, and samples/. Node strips types only outside node_modules, so an
//                 installed package must hold JavaScript
//
// Which one runs is told by this module's own file: index.ts in a checkout, index.js in the package.
// Everything that finds a file of Sandtable's own, rather than of a project, asks here: the features
// to discover, the daemon `start` starts, the MCP server the Agents screen hands out, the web app the
// daemon serves, the docs `sandtable docs` opens, the stack manifests, the presets, the samples, and
// the version.

import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";

export type InstallKind = "checkout" | "package";

export interface Install {
  kind: InstallKind;
  // The repository's root, or the installed package's.
  root: string;
  // The extension of every runtime module: ".ts" in a checkout, ".js" in the package.
  moduleExtension: ".ts" | ".js";
  // features/<name>/server and features/<name>/shared, found by folder.
  features: string;
  // The built web app the daemon serves. In a checkout it exists once `npm run build -w apps/web`
  // has run; the package always holds it.
  webDist: string;
  // The built documentation site, plain files that open from file://. In a checkout it exists once
  // `npm run build -w apps/docs` has run; the package always holds it.
  docsDist: string;
  // The documentation's Markdown pages and nav.json, which the MCP server's docs tools read. Both
  // trees hold them.
  docsPages: string;
  // stacks/<id>.json, the stack manifests.
  stacks: string;
  // Ready-made specs.
  presets: string;
  // The samples, ready-made projects such as hello.
  samples: string;
  // The entry modules of the CLI, the daemon, and the MCP server.
  cliMain: string;
  daemonMain: string;
  mcpMain: string;
}

// The samples that ship with Sandtable, by their folder in samples/.
export const SAMPLES: readonly string[] = ["hello"];

// The install a module at `file` belongs to: `file` is this module's own path in that tree,
// packages/install/src/index.<ts|js>.
export function installAt(file: string): Install {
  const extension = extname(file);
  if (extension !== ".ts" && extension !== ".js") throw new Error(`${file} is neither a TypeScript source nor its compiled JavaScript`);
  const root = resolve(dirname(file), "..", "..", "..");
  const entry = (app: string): string => join(root, "apps", app, "src", `main${extension}`);
  return {
    kind: extension === ".ts" ? "checkout" : "package",
    root,
    moduleExtension: extension,
    features: join(root, "features"),
    webDist: join(root, "apps", "web", "dist"),
    docsDist: join(root, "apps", "docs", "dist"),
    docsPages: join(root, "docs", "site"),
    stacks: join(root, "stacks"),
    presets: join(root, "presets"),
    samples: join(root, "samples"),
    cliMain: entry("cli"),
    daemonMain: entry("daemon"),
    mcpMain: entry("mcp"),
  };
}

// The install this code runs from.
export const install: Install = installAt(import.meta.filename);

// A feature's entry module: features/<name>/<area>/index.ts in a checkout, index.js in the package.
export function featureEntry(at: Pick<Install, "features" | "moduleExtension">, name: string, area: "server" | "shared"): string {
  return join(at.features, name, area, `index${at.moduleExtension}`);
}

// A word of a shell command: as it is when it needs no quotes, in single quotes otherwise.
function shellWord(text: string): string {
  return /^[A-Za-z0-9_./~:@%+=,-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

// The command that starts the daemon for a project, as the person types it: the daemon of this
// checkout or package, by its full path, so it works from any folder.
export function daemonCommand(root: string, at: Pick<Install, "daemonMain"> = install): string {
  return `node ${shellWord(at.daemonMain)} --root ${shellWord(root)}`;
}

// The version in the root package.json: the repository's, or the package's, which the package takes
// from the repository's when it is built.
export async function versionOf(at: Pick<Install, "root">): Promise<string> {
  const file = join(at.root, "package.json");
  const data = JSON.parse(await readFile(file, "utf8")) as { version?: unknown };
  if (typeof data.version !== "string" || data.version === "") throw new Error(`${file} has no version`);
  return data.version;
}

export { staleWebBuild, staleWebBuildMessage, type StaleWebBuild } from "./web-build.ts";
