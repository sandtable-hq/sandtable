// Which web module owns a path. Pure, so it is tested without Vite.

import type { WebModule } from "@sandtable/model";
import { isWithin, normalizePath } from "../router/match.ts";

/** Sorted by section, then order, then name. Fails on two modules with one name or one path. */
export function arrangeModules<M extends WebModule<unknown, unknown>>(modules: readonly M[]): M[] {
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const m of modules) {
    const path = normalizePath(m.nav.path);
    if (path === "/") throw new Error(`Module ${m.name} cannot own the root path`);
    if (names.has(m.name)) throw new Error(`Two web modules are named ${m.name}`);
    if (paths.has(path)) throw new Error(`Two web modules own ${path}`);
    names.add(m.name);
    paths.add(path);
  }
  const section = (m: M) => (m.nav.section === "main" ? 0 : 1);
  return [...modules].sort((a, b) => section(a) - section(b) || a.nav.order - b.nav.order || a.name.localeCompare(b.name));
}

export interface ModuleMatch<M> {
  module: M;
  base: string;
  rest: string;
}

/** The module whose path holds the pathname. The longest path wins. */
export function findModule<M extends WebModule<unknown, unknown>>(modules: readonly M[], pathname: string): ModuleMatch<M> | null {
  let best: ModuleMatch<M> | null = null;
  for (const module of modules) {
    const base = normalizePath(module.nav.path);
    if (!isWithin(base, pathname)) continue;
    if (best && best.base.length >= base.length) continue;
    const path = normalizePath(pathname);
    best = { module, base, rest: path === base ? "/" : path.slice(base.length) };
  }
  return best;
}

/** Where "/" goes: the first module in the main section. */
export function homePath(modules: readonly WebModule<unknown, unknown>[]): string | null {
  const first = modules.find((m) => m.nav.section === "main") ?? modules[0];
  return first ? normalizePath(first.nav.path) : null;
}
