// Reads a stack manifest and keeps a verified, read-only copy of the upstream
// files it names. Upstream version strings live only in `stacks/`.

import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stackManifestPath, upstreamDir } from "./paths.ts";

export interface StackManifest {
  id: string;
  splice: string;
  canton: string;
  damlSdk: string;
  minCompose: string;
  upstream: {
    // GitHub repository and tag the files are read from, and the folder inside it.
    repository: string;
    tag: string;
    path: string;
  };
  // Path relative to `upstream.path`, mapped to its sha256 and whether it is executable.
  upstreamFiles: Record<string, { sha256: string; executable?: boolean }>;
}

export async function readManifest(stackId: string): Promise<StackManifest> {
  return JSON.parse(await readFile(stackManifestPath(stackId), "utf8")) as StackManifest;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function sourceUrl(manifest: StackManifest, file: string): string {
  const { repository, tag, path } = manifest.upstream;
  return `https://raw.githubusercontent.com/${repository}/${tag}/${path}/${file}`;
}

export interface EnsureResult {
  fetched: string[];
  verified: string[];
}

// Makes sure every upstream file is in the cache and matches the manifest.
// A mismatch is an error: it means upstream changed under a pinned tag, or the cache was edited.
export async function ensureUpstream(manifest: StackManifest): Promise<EnsureResult> {
  const root = upstreamDir(manifest.id);
  const result: EnsureResult = { fetched: [], verified: [] };
  for (const [file, expected] of Object.entries(manifest.upstreamFiles)) {
    const target = join(root, file);
    let data: Buffer | undefined;
    try {
      data = await readFile(target);
    } catch {
      data = undefined;
    }
    if (data === undefined) {
      const response = await fetch(sourceUrl(manifest, file));
      if (!response.ok) throw new Error(`fetch failed (${response.status}) for ${file}`);
      data = Buffer.from(await response.arrayBuffer());
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
      result.fetched.push(file);
    }
    const actual = sha256(data);
    if (actual !== expected.sha256) {
      throw new Error(`checksum mismatch for ${file}: expected ${expected.sha256}, got ${actual}`);
    }
    await chmod(target, expected.executable ? 0o755 : 0o644);
    result.verified.push(file);
  }
  return result;
}

// Used once per new stack to fill in `upstreamFiles`. Fetches every listed file and returns its checksum.
export async function computeChecksums(
  manifest: StackManifest,
  files: { path: string; executable: boolean }[],
): Promise<StackManifest["upstreamFiles"]> {
  const out: StackManifest["upstreamFiles"] = {};
  for (const file of files) {
    const response = await fetch(sourceUrl(manifest, file.path));
    if (!response.ok) throw new Error(`fetch failed (${response.status}) for ${file.path}`);
    const data = Buffer.from(await response.arrayBuffer());
    out[file.path] = file.executable ? { sha256: sha256(data), executable: true } : { sha256: sha256(data) };
  }
  return out;
}
