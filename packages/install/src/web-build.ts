// In a checkout the web UI is built by hand into apps/web/dist (`npm run build -w apps/web`), and
// nothing rebuilds it. A build older than the sources it comes from shows the screens as they were
// when it was built, such as without a screen a later change added. This compares the two, so the
// daemon and `sandtable start` can say so when they start. The package always holds a matching
// build, so there is nothing to say there.

import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Install } from "./index.ts";

export interface StaleWebBuild {
  builtAt: Date;
  // The source changed most recently, relative to the install's root, and when.
  changed: string;
  changedAt: Date;
}

// Where the web UI's code comes from: the app, the UI kit and Markdown packages it uses, and every
// feature's web and shared folders. Tests and docs are left out.
function sourceDirs(at: Install, features: string[]): string[] {
  return [
    join(at.root, "apps", "web", "src"),
    join(at.root, "apps", "web", "index.html"),
    join(at.root, "packages", "ui", "src"),
    join(at.root, "packages", "markdown", "src"),
    ...features.flatMap((name) => [join(at.features, name, "web"), join(at.features, name, "shared")]),
  ];
}

const counts = (path: string): boolean => !/\.test\.tsx?$/.test(path) && !/\.md$/.test(path);

async function newest(path: string): Promise<{ path: string; at: number } | null> {
  let info;
  try {
    info = await stat(path);
  } catch {
    return null;
  }
  if (!info.isDirectory()) return counts(path) ? { path, at: info.mtimeMs } : null;
  let best: { path: string; at: number } | null = null;
  const entries = await readdir(path, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    if (!counts(file)) continue;
    const at = (await stat(file).catch(() => null))?.mtimeMs;
    if (at !== undefined && (best === null || at > best.at)) best = { path: file, at };
  }
  return best;
}

// Null when there is nothing to say: the package, no build yet (the daemon says that itself), a
// build newer than every source, or sources that cannot be read.
export async function staleWebBuild(at: Install): Promise<StaleWebBuild | null> {
  if (at.kind !== "checkout") return null;
  const built = await stat(join(at.webDist, "index.html")).catch(() => null);
  if (built === null) return null;
  const features = (await readdir(at.features, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  let latest: { path: string; at: number } | null = null;
  for (const dir of sourceDirs(at, features)) {
    const found = await newest(dir);
    if (found !== null && (latest === null || found.at > latest.at)) latest = found;
  }
  if (latest === null || latest.at <= built.mtimeMs) return null;
  return { builtAt: new Date(built.mtimeMs), changed: relative(at.root, latest.path), changedAt: new Date(latest.at) };
}

export function staleWebBuildMessage(stale: StaleWebBuild): string {
  const when = (date: Date): string => date.toLocaleString();
  return (
    `The web UI in apps/web/dist was built ${when(stale.builtAt)}, before its sources last changed (${stale.changed}, ${when(stale.changedAt)}), ` +
    "so it may show screens as they were then, without newer ones. Rebuild it with: npm run build -w apps/web"
  );
}
