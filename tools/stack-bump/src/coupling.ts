// Which upstream files Sandtable depends on most, and why (PLAN.md section 16, "Why upgrades
// stay cheap"). Units run upstream files unmodified, so the coupling is the overlay (service names,
// ports, a few variable names), the environment rendered in place of `start.sh`, and the files
// mounted into the shared processes. A change to one of these files is the first thing to review.

export interface CouplingRule {
  id: string;
  // Why a change to a matching file matters, as one sentence for the report.
  reason: string;
  matches(path: string, layoutFiles: ReadonlySet<string>): boolean;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export const COUPLING_RULES: readonly CouplingRule[] = [
  {
    id: "shared-layout",
    reason: "The shared layout reads or mounts this file (UPSTREAM_FILES in layouts/shared/src/upstream.ts).",
    matches: (path, layoutFiles) => layoutFiles.has(path),
  },
  {
    id: "compose",
    reason: "A Compose file: the overlay and the unit kinds rely on its service names, ports, networks, and volumes.",
    matches: (path) => /^(docker-)?compose([.-][^/]*)?\.ya?ml$/.test(basename(path)),
  },
  {
    id: "env",
    reason: "Environment defaults: the environment Sandtable renders relies on these variable names and values.",
    matches: (path) => basename(path) === ".env" || basename(path).endsWith(".env"),
  },
  {
    id: "start-script",
    reason: "Sandtable renders what this script exports instead of running it.",
    matches: (path) => basename(path) === "start.sh",
  },
  {
    id: "validator-model",
    reason: "The validator unit's configuration blocks are modeled on this app-user role file (units/validator/src/config.ts).",
    matches: (path) => /^localnet\/conf\/(canton|splice)\/app-user\//.test(path),
  },
  {
    id: "sv-ports",
    reason: "The SV unit's container ports are the ports this file gives upstream's sv role (units/sv/src/ports.ts).",
    matches: (path) => /^localnet\/conf\/(canton|splice)\/sv\/app\.conf$/.test(path) || path === "localnet/env/common.env",
  },
];

// The reasons a change to `path` needs a careful review, empty when it has none.
export function couplingReasons(path: string, layoutFiles: ReadonlySet<string>): string[] {
  return COUPLING_RULES.filter((rule) => rule.matches(path, layoutFiles)).map((rule) => rule.reason);
}
