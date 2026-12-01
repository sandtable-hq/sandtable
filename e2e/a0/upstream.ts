// The stack's upstream files for the run: a verified copy to read the images from and to hand the
// shared-layout suite, and a copy in each daemon's folder, so the daemons the suites start do not each
// fetch them again. A daemon keeps them in <its project folder>/.sandtable/cache/upstream/<stack>
// (apps/daemon/src/main.ts) and verifies them against the manifest itself.

import { cp, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { StackManifest } from "@sandtable/model";
import { checkStackFiles, stackCacheDir } from "@sandtable/runtime";

export function cacheRootOf(projectDir: string): string {
  return join(projectDir, ".sandtable", "cache", "upstream");
}

// Where a verified copy may already be: this checkout's cache, the main checkout's when this is an
// agent worktree, each daemon folder's, and the M0 spike's (.workbench), which holds the same files.
export function upstreamCandidates(root: string, daemonDirs: readonly string[]): string[] {
  const marker = `${join(".claude", "worktrees")}`;
  const checkout = root.includes(`/${marker}/`) ? root.slice(0, root.indexOf(`/${marker}/`)) : root;
  const roots = [
    cacheRootOf(root),
    cacheRootOf(checkout),
    ...daemonDirs.map((dir) => cacheRootOf(join(root, dir))),
    join(checkout, ".workbench", "cache", "upstream"),
  ];
  return [...new Set(roots)];
}

export type UpstreamCheck = (manifest: StackManifest, cacheRoot: string) => Promise<{ status: string }[]>;

// The first cache root whose files all match the manifest's checksums, or null.
export async function findVerifiedUpstream(
  manifest: StackManifest,
  cacheRoots: readonly string[],
  check: UpstreamCheck = checkStackFiles,
): Promise<string | null> {
  for (const cacheRoot of cacheRoots) {
    try {
      const files = await check(manifest, cacheRoot);
      if (files.length > 0 && files.every((file) => file.status === "ok" || file.status === "writable")) return cacheRoot;
    } catch {
      // Not readable: try the next.
    }
  }
  return null;
}

// Copies the verified files into each daemon folder that has no copy yet. Returns the folders seeded.
export async function seedUpstream(manifest: StackManifest, verifiedCacheRoot: string, daemonDirs: readonly string[]): Promise<string[]> {
  const source = stackCacheDir(manifest, verifiedCacheRoot);
  const seeded: string[] = [];
  for (const dir of daemonDirs) {
    const target = stackCacheDir(manifest, cacheRootOf(dir));
    if (target === source) continue;
    const present = await stat(target).then(
      () => true,
      () => false,
    );
    if (present) continue;
    await mkdir(dirname(target), { recursive: true });
    await cp(source, target, { recursive: true });
    seeded.push(dir);
  }
  return seeded;
}
