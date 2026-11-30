// Fills `upstreamFiles` in a stack manifest with the checksum of every file under
// the manifest's upstream folders. Run once when a stack is added:
//
//   node e2e/spike/pin-upstream.ts splice-0.10.3 validator sv
//
// After that, `ensureUpstream` only verifies.

import { readFile, writeFile } from "node:fs/promises";
import { stackManifestPath } from "./lib/paths.ts";
import { computeChecksums, type StackManifest } from "./lib/stack.ts";

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
}

const [stackId, ...folders] = process.argv.slice(2);
if (!stackId || folders.length === 0) {
  console.error("usage: node e2e/spike/pin-upstream.ts <stack-id> <folder>...");
  process.exit(2);
}

const manifestPath = stackManifestPath(stackId);
const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as StackManifest;
const { repository, tag, path } = manifest.upstream;

const response = await fetch(`https://api.github.com/repos/${repository}/git/trees/${tag}?recursive=1`);
if (!response.ok) throw new Error(`tree listing failed (${response.status})`);
const tree = (await response.json()) as { tree: TreeEntry[]; truncated: boolean };
if (tree.truncated) throw new Error("tree listing was truncated");

const prefix = `${path}/`;
const files = tree.tree
  .filter((entry) => entry.type === "blob" && entry.path.startsWith(prefix))
  .map((entry) => ({ path: entry.path.slice(prefix.length), executable: entry.mode === "100755" }))
  .filter((entry) => folders.some((folder) => entry.path.startsWith(`${folder}/`)))
  .sort((a, b) => a.path.localeCompare(b.path));

manifest.upstreamFiles = await computeChecksums(manifest, files);
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`pinned ${files.length} files in ${manifestPath}`);
