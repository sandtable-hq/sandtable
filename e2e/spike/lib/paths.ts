// Where the spike keeps things. Everything it writes at run time lives under
// `.workbench/`, which is git-ignored.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const repoRoot = resolve(here, "..", "..", "..");
export const workDir = join(repoRoot, ".workbench");
export const resultsDir = join(workDir, "spike", "results");

export function stackManifestPath(stackId: string): string {
  return join(repoRoot, "stacks", `${stackId}.json`);
}

// Read-only copy of the upstream files for one stack. Never edited.
export function upstreamDir(stackId: string): string {
  return join(workDir, "cache", "upstream", stackId);
}

// Generated files for one unit of one network.
export function unitDir(network: string, unit: string): string {
  return join(workDir, "spike", network, "units", unit);
}
