// The runtime modules the package holds, each compiled to JavaScript (PLAN.md section 18, phase A5).
//
// A module is compiled the way Node runs it in a checkout: Node's own type stripper
// (stripTypeScriptTypes) replaces its types with whitespace, so every line and column stays where it
// was. Then each import it keeps is rewritten to the compiled file at the same path: "./x.ts" becomes
// "./x.js", and "@sandtable/<name>" the relative path of the file that workspace exports. The package
// holds no workspace package.json and no node_modules of its own; its only bare imports are Node
// built-ins and the allowlist's runtime packages.
//
// The walk starts from the entry modules and follows every import the compiled code keeps, so the
// package holds what runs and nothing else. It stops the build when a module would bring test code,
// a web module, or a package outside the allowlist's runtime section, or when a module other than
// packages/install finds files relative to itself (import.meta.dirname, filename, url, or resolve),
// which would find nothing once installed.

import { readFile } from "node:fs/promises";
import { isBuiltin, stripTypeScriptTypes } from "node:module";
import { join, posix } from "node:path";
import ts from "typescript";

// The one module that finds Sandtable's own files relative to itself.
export const INSTALL_MODULE = "packages/install/src/index.ts";

export interface Workspace {
  name: string;
  // Repository-relative, with forward slashes.
  dir: string;
  exports: Readonly<Record<string, string>>;
}

export interface CompiledModule {
  // Repository-relative path of the TypeScript source.
  source: string;
  // Repository-relative path of the compiled file: the source's, ending in .js.
  path: string;
  code: string;
}

export interface ModuleGraph {
  modules: CompiledModule[];
  // The bare packages the compiled code imports, outside the workspaces and Node's built-ins.
  externals: string[];
  // Where a module imports something whose name is computed: feature discovery.
  computedImports: { module: string; line: number }[];
}

export class PackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageError";
  }
}

// Test code, as the repository's checks define it (tools/checks rules.ts isTestCode).
export function isTestCode(path: string): boolean {
  return (
    /\.(?:test|spec|qual)\.[cm]?[jt]sx?$/.test(path) ||
    path.startsWith("e2e/") ||
    path.startsWith("packages/testkit/") ||
    path.startsWith("fixtures/") ||
    /(?:^|\/)(?:test|tests|testing)\//.test(path)
  );
}

// Where runtime modules may come from: the CLI, the daemon, the MCP server, the packages, the units,
// the layouts, and each feature's server/ and shared/.
const RUNTIME_PLACES = [
  /^apps\/(?:cli|daemon|mcp)\/src\//,
  /^packages\/[^/]+\/src\//,
  /^units\/[^/]+\/src\//,
  /^layouts\/[^/]+\/src\//,
  /^features\/[^/]+\/(?:server|shared)\//,
];

export function isRuntimePlace(path: string): boolean {
  return RUNTIME_PLACES.some((place) => place.test(path)) && path.endsWith(".ts") && !path.endsWith(".d.ts");
}

// "@scope/name/sub" -> ["@scope/name", "./sub"]; "name" -> ["name", "."].
export function splitSpecifier(specifier: string): [string, string] {
  const parts = specifier.split("/");
  const count = specifier.startsWith("@") ? 2 : 1;
  const rest = parts.slice(count).join("/");
  return [parts.slice(0, count).join("/"), rest === "" ? "." : `./${rest}`];
}

export function compiledPath(source: string): string {
  return source.replace(/\.ts$/, ".js");
}

// The relative specifier from one compiled file to another.
export function relativeSpecifier(from: string, to: string): string {
  const relative = posix.relative(posix.dirname(from), to);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

interface Reference {
  specifier: string;
  // The string literal's span in the code, quotes included.
  start: number;
  end: number;
  line: number;
}

interface Scan {
  references: Reference[];
  computed: number[];
  // Lines where import.meta.dirname, filename, url, or resolve with a computed argument is read.
  selfRelative: number[];
}

function isImportMeta(node: ts.Node): boolean {
  return ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword && node.name.text === "meta";
}

// Every import of the compiled code: static imports and re-exports, import() and
// import.meta.resolve() with a literal argument, and where the name is computed instead.
export function scanImports(code: string, fileName: string): Scan {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const scan: Scan = { references: [], computed: [], selfRelative: [] };
  const lineOf = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const literal = (node: ts.Node | undefined): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
  const add = (node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral): void => {
    scan.references.push({ specifier: node.text, start: node.getStart(file), end: node.end, line: lineOf(node) });
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && literal(node.moduleSpecifier))
      add(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (literal(node.arguments[0])) add(node.arguments[0]);
      else scan.computed.push(lineOf(node));
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && isImportMeta(node.expression.expression)) {
      if (node.expression.name.text === "resolve" && literal(node.arguments[0])) add(node.arguments[0]);
      else scan.selfRelative.push(lineOf(node));
    } else if (ts.isPropertyAccessExpression(node) && isImportMeta(node.expression) && ["dirname", "filename", "url"].includes(node.name.text))
      scan.selfRelative.push(lineOf(node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return scan;
}

// Replaces each reference's literal with the specifier `rewrite` gives, in double quotes.
function rewriteReferences(code: string, references: readonly Reference[], rewrite: (reference: Reference) => string): string {
  let result = code;
  for (const reference of [...references].sort((a, b) => b.start - a.start)) {
    const replacement = rewrite(reference);
    if (replacement !== reference.specifier) result = `${result.slice(0, reference.start)}${JSON.stringify(replacement)}${result.slice(reference.end)}`;
  }
  return result;
}

// The file a workspace exports at a subpath, repository-relative.
function exportOf(workspace: Workspace, subpath: string): string | undefined {
  const target = workspace.exports[subpath];
  return target === undefined ? undefined : posix.normalize(posix.join(workspace.dir, target));
}

export interface GraphOptions {
  root: string;
  entries: readonly string[];
  workspaces: ReadonlyMap<string, Workspace>;
  // The packages the compiled code may import: the allowlist's runtime section.
  allowedExternals: ReadonlySet<string>;
  read?: (path: string) => Promise<string>;
}

// Compiles every module reachable from the entries, following what the compiled code imports.
export async function compileGraph(options: GraphOptions): Promise<ModuleGraph> {
  const read = options.read ?? ((path: string) => readFile(join(options.root, path), "utf8"));
  const compiled = new Map<string, CompiledModule>();
  const externals = new Set<string>();
  const computedImports: ModuleGraph["computedImports"] = [];
  // Who first brought each module in, to say why something unwanted is in the package.
  const broughtBy = new Map<string, string>();
  const chain = (path: string): string => {
    const steps = [path];
    for (let at = broughtBy.get(path); at !== undefined; at = broughtBy.get(at)) steps.push(at);
    return steps.reverse().join(" -> ");
  };
  const queue: string[] = [];
  const enqueue = (path: string, from: string | null): void => {
    if (compiled.has(path) || queue.includes(path)) return;
    if (from !== null) broughtBy.set(path, from);
    if (isTestCode(path)) throw new PackageError(`test code would ship: ${chain(path)}`);
    if (!isRuntimePlace(path))
      throw new PackageError(
        `${path} is not a runtime module of the CLI, the daemon, the MCP server, a package, a unit, a layout, or a feature's server/ or shared/: ${chain(path)}`,
      );
    queue.push(path);
  };
  for (const entry of options.entries) enqueue(entry, null);

  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    let source: string;
    try {
      source = await read(path);
    } catch {
      throw new PackageError(`${chain(path)}: ${path} cannot be read`);
    }
    let code: string;
    try {
      code = stripTypeScriptTypes(source, { mode: "strip" });
    } catch (error) {
      throw new PackageError(`${path} cannot be stripped of its types: ${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}`);
    }
    const out = compiledPath(path);
    const scan = scanImports(code, out);
    if (scan.selfRelative.length > 0 && path !== INSTALL_MODULE)
      throw new PackageError(
        `${path}:${scan.selfRelative[0]} finds a file relative to itself with import.meta, which finds nothing once installed. Ask packages/install for Sandtable's own files`,
      );
    for (const line of scan.computed) computedImports.push({ module: path, line });
    const rewritten = rewriteReferences(code, scan.references, (reference) => {
      const { specifier } = reference;
      const at = `${path}:${reference.line}`;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const target = posix.normalize(posix.join(posix.dirname(path), specifier));
        if (!target.endsWith(".ts")) throw new PackageError(`${at} imports ${specifier}, which is not a .ts module`);
        enqueue(target, path);
        return relativeSpecifier(out, compiledPath(target));
      }
      if (isBuiltin(specifier)) return specifier;
      if (specifier.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) throw new PackageError(`${at} imports ${specifier}, which no package can hold`);
      const [name, subpath] = splitSpecifier(specifier);
      const workspace = options.workspaces.get(name);
      if (workspace === undefined) {
        if (!options.allowedExternals.has(name)) throw new PackageError(`${at} imports ${name}, which is not a runtime package in dependency-allowlist.json`);
        externals.add(name);
        return specifier;
      }
      const target = exportOf(workspace, subpath);
      if (target === undefined) throw new PackageError(`${at} imports ${specifier}, which ${workspace.dir}/package.json does not export`);
      enqueue(target, path);
      return relativeSpecifier(out, compiledPath(target));
    });
    compiled.set(path, { source: path, path: out, code: rewritten });
  }
  return {
    modules: [...compiled.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    externals: [...externals].sort(),
    computedImports,
  };
}
