// Checks a built package before it is packed: it holds JavaScript only, no test code, and every import
// of its Node modules resolves inside it, to a Node built-in, or to one of its dependencies. The
// browser files it holds, the built web app and documentation site, are not Node modules and are not
// followed.

import { readdir, readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { SAMPLES } from "@sandtable/install";
import { PACKAGE_BINS, PACKAGE_FOLDERS, PACKAGE_LEGAL_FILES } from "./manifest.ts";
import { isTestCode, scanImports, splitSpecifier } from "./modules.ts";

// Every file under `dir`, as sorted relative paths with forward slashes.
export async function listPackageFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(join(dir, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  };
  await walk("");
  return files.sort();
}

// Browser files: the built web app and documentation site. Samples hold specs and DARs, and docs/site
// the documentation's Markdown: no module.
function isBrowserFile(path: string): boolean {
  return path.startsWith("apps/web/dist/") || path.startsWith("apps/docs/dist/") || path.startsWith("samples/") || path.startsWith("docs/site/");
}

export async function verifyPackage(dir: string, dependencies: ReadonlySet<string>): Promise<{ files: string[]; problems: string[] }> {
  const files = await listPackageFiles(dir);
  const present = new Set(files);
  const problems: string[] = [];
  const allowedTop = new Set<string>([...PACKAGE_FOLDERS, ...PACKAGE_LEGAL_FILES, "package.json", "README.md"]);
  for (const path of files) {
    const top = path.split("/")[0] ?? "";
    if (!allowedTop.has(top)) problems.push(`${path} is outside the package's folders`);
    if (/\.(?:[cm]?ts|tsx)$/.test(path)) problems.push(`${path} is TypeScript, which Node does not run inside node_modules`);
    if (!isBrowserFile(path) && isTestCode(path)) problems.push(`${path} is test code`);
    if (!path.endsWith(".js") || isBrowserFile(path)) continue;
    const code = await readFile(join(dir, path), "utf8");
    for (const reference of scanImports(code, path).references) {
      const { specifier } = reference;
      const at = `${path}:${reference.line}`;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const target = posix.normalize(posix.join(posix.dirname(path), specifier));
        if (!present.has(target)) problems.push(`${at} imports ${specifier}, which the package does not hold`);
      } else if (!isBuiltin(specifier) && !dependencies.has(splitSpecifier(specifier)[0])) {
        problems.push(`${at} imports ${specifier}, which is neither a Node built-in nor a dependency of the package`);
      }
    }
  }
  for (const [bin, path] of Object.entries(PACKAGE_BINS)) {
    if (!present.has(path)) problems.push(`the ${bin} command's entry ${path} is missing`);
    else if (!(await readFile(join(dir, path), "utf8")).startsWith("#!/usr/bin/env node\n")) problems.push(`${path} does not start with #!/usr/bin/env node`);
  }
  const needed = [
    "package.json",
    "apps/daemon/src/main.js",
    "packages/install/src/index.js",
    "apps/web/dist/index.html",
    "apps/docs/dist/index.html",
    "docs/site/nav.json",
    ...SAMPLES.map((name) => `samples/${name}/sandtable.json`),
  ];
  for (const path of needed) if (!present.has(path)) problems.push(`${path} is missing`);
  if (!files.some((path) => /^stacks\/[^/]+\.json$/.test(path))) problems.push("stacks/ holds no stack manifest");
  return { files, problems };
}
