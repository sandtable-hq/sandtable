import { readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { byLocation, listFiles, type CheckResult, type Violation } from "./files.ts";
import { readManifests, resolveWorkspaceSubpath, splitSpecifier, type Manifest } from "./manifests.ts";
import { CONTENT_RULES, IMPORT_RULES, type ContentRule, type ImportEdge, type ImportRule } from "./rules.ts";
import { findImports, tokenize, type ImportReference } from "./tokens.ts";

const SOURCE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;

export function resolveImport(from: string, reference: ImportReference, workspaces: ReadonlyMap<string, Manifest>): ImportEdge {
  const { specifier, line } = reference;
  const edge: ImportEdge = { from, specifier, line, to: undefined, builtin: false, external: undefined };
  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
    const to = posix.normalize(posix.join(posix.dirname(from), specifier));
    if (to !== ".." && !to.startsWith("../")) edge.to = to;
  } else if (specifier.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
    // An absolute path or a URL ("node:fs" aside) cannot be placed in the repository.
    edge.builtin = isBuiltin(specifier);
  } else if (isBuiltin(specifier)) {
    edge.builtin = true;
  } else {
    const [name, subpath] = splitSpecifier(specifier);
    const workspace = workspaces.get(name);
    if (workspace) edge.to = resolveWorkspaceSubpath(workspace, subpath);
    else edge.external = name;
  }
  return edge;
}

// Every TypeScript and JavaScript file in the repository follows IMPORT_RULES, and every file follows
// the CONTENT_RULES that apply to it. Imports of workspace packages are resolved to their directories,
// so a rule cannot be dodged by importing a package name instead of a relative path.
export async function checkBoundaries(
  root: string,
  rules: { imports: readonly ImportRule[]; content: readonly ContentRule[] } = { imports: IMPORT_RULES, content: CONTENT_RULES },
): Promise<CheckResult> {
  const files = await listFiles(root);
  const { manifests } = await readManifests(root, files);
  const workspaces = new Map(manifests.flatMap((manifest) => (manifest.name ? [[manifest.name, manifest] as const] : [])));
  const violations: Violation[] = [];
  let sources = 0;
  for (const path of files) {
    const isSource = SOURCE_FILE.test(path);
    const contentRules = rules.content.filter((rule) => rule.appliesTo(path));
    if (!isSource && contentRules.length === 0) continue;
    const text = await readFile(join(root, path), "utf8");
    const tokens = isSource ? tokenize(text) : undefined;
    if (tokens) {
      sources++;
      for (const reference of findImports(tokens)) {
        const edge = resolveImport(path, reference, workspaces);
        for (const rule of rules.imports) {
          const message = rule.check(edge);
          if (message) violations.push({ file: path, line: edge.line, rule: rule.id, message });
        }
      }
    }
    for (const rule of contentRules) {
      for (const finding of rule.check({ path, text, tokens })) violations.push({ file: path, line: finding.line, rule: rule.id, message: finding.message });
    }
  }
  return { violations: violations.sort(byLocation), summary: `${sources} source file${sources === 1 ? "" : "s"}` };
}
