// The module registry (PLAN.md section 9). Each feature's `features/<name>/server/index.ts`
// default-exports a ServerModule whose name is the folder name and whose routes are all under
// `/api/<name>`. Discovery finds them; mounting checks them and is given the list, so tests pass
// modules in directly. In the installed package each entry is index.js (packages/install).

import { readdir, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { featureEntry, install, type Install } from "@sandtable/install";
import type { ServerModule } from "@sandtable/model";
import type { Router } from "./router.ts";

const MODULE_NAME = /^[a-z][a-z0-9-]*$/;

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function isServerModule(value: unknown): value is ServerModule {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ServerModule>;
  return typeof candidate.name === "string" && Array.isArray(candidate.routes);
}

// Imports every features/<name>/server/index.ts and returns its default export, in folder order.
export async function discoverServerModules(
  featuresDir: string,
  moduleExtension: Install["moduleExtension"] = install.moduleExtension,
): Promise<ServerModule[]> {
  let names: string[];
  try {
    names = (await readdir(featuresDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const modules: ServerModule[] = [];
  for (const name of names) {
    const entry = featureEntry({ features: featuresDir, moduleExtension }, name, "server");
    if (!(await exists(entry))) continue;
    const loaded = (await import(pathToFileURL(entry).href)) as { default?: unknown };
    if (!isServerModule(loaded.default)) throw new Error(`${entry} must default-export a ServerModule`);
    if (loaded.default.name !== name) throw new Error(`${entry} exports module "${loaded.default.name}", but its folder is "${name}"`);
    modules.push(loaded.default);
  }
  return modules;
}

// Checks every module and adds its routes to the router. A problem stops the daemon from starting:
// a feature that cannot be mounted is a build error, not something to skip.
export function mountModules(router: Router, modules: ServerModule[]): void {
  const names = new Set<string>();
  for (const module of modules) {
    if (!MODULE_NAME.test(module.name)) throw new Error(`module name "${module.name}" must be lowercase letters, digits, and hyphens`);
    if (names.has(module.name)) throw new Error(`two modules are named "${module.name}"`);
    names.add(module.name);
    const prefix = `/api/${module.name}`;
    for (const route of module.routes) {
      if (route.path !== prefix && !route.path.startsWith(`${prefix}/`)) {
        throw new Error(`module ${module.name} has route ${route.method} ${route.path}, outside ${prefix}`);
      }
      router.add(route, module.name);
    }
  }
}
