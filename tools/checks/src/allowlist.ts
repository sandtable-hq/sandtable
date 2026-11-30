import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { byLocation, escapeRegExp, lineMatching, listFiles, type CheckResult, type Violation } from "./files.ts";
import { isRecord, readManifests, type Manifest } from "./manifests.ts";

export type PackageKind = "runtime" | "development";

export interface Allowlist {
  runtime: ReadonlySet<string>;
  development: ReadonlySet<string>;
}

// Which allowlist kind each package.json section may draw from.
export const SECTION_KINDS: Readonly<Record<string, PackageKind>> = {
  dependencies: "runtime",
  peerDependencies: "runtime",
  optionalDependencies: "runtime",
  devDependencies: "development",
};

const RULE = "dependency-allowlist";

export function parseAllowlist(text: string): Allowlist {
  const data: unknown = JSON.parse(text);
  if (!isRecord(data)) throw new Error("dependency-allowlist.json is not a JSON object");
  const names = (kind: PackageKind): Set<string> => {
    const entries = data[kind];
    if (!Array.isArray(entries)) throw new Error(`dependency-allowlist.json has no "${kind}" array`);
    return new Set(
      entries.map((entry, index) => {
        if (!isRecord(entry) || typeof entry.name !== "string" || entry.name === "") {
          throw new Error(`dependency-allowlist.json: "${kind}"[${index}] has no "name"`);
        }
        return entry.name;
      }),
    );
  };
  return { runtime: names("runtime"), development: names("development") };
}

// A version range from the registry. Rejects aliases ("npm:other@1"), git, URLs, and paths, which
// would install something other than the allowlisted package of that name.
function isRegistryRange(spec: string): boolean {
  return !/[:/]/.test(spec);
}

function checkManifest(manifest: Manifest, allowlist: Allowlist, internal: ReadonlySet<string>): Violation[] {
  const violations: Violation[] = [];
  for (const [section, expected] of Object.entries(SECTION_KINDS)) {
    const dependencies = manifest.data[section];
    if (dependencies === undefined) continue;
    const sectionLine = lineMatching(manifest.text, new RegExp(`"${section}"\\s*:`)) ?? 1;
    if (!isRecord(dependencies)) {
      violations.push({ file: manifest.file, line: sectionLine, rule: RULE, message: `"${section}" is not an object` });
      continue;
    }
    for (const [name, spec] of Object.entries(dependencies)) {
      if (internal.has(name)) continue;
      const line = lineMatching(manifest.text, new RegExp(`"${escapeRegExp(name)}"\\s*:`), sectionLine) ?? sectionLine;
      const report = (message: string): void => {
        violations.push({ file: manifest.file, line, rule: RULE, message });
      };
      const kinds = (["runtime", "development"] as const).filter((kind) => allowlist[kind].has(name));
      if (kinds.length === 0) {
        report(`"${name}" in ${section} is not in dependency-allowlist.json`);
      } else if (!kinds.includes(expected)) {
        const belongs = kinds[0] === "runtime" ? "dependencies" : "devDependencies";
        report(`"${name}" is a ${kinds[0]} package in dependency-allowlist.json and belongs in ${belongs}, not ${section}`);
      }
      if (typeof spec !== "string" || !isRegistryRange(spec)) {
        report(`"${name}" must use a version range from the registry, not ${JSON.stringify(spec)}`);
      }
    }
  }
  return violations;
}

// Every package.json in the repository lists only allowlisted packages: runtime packages in
// dependencies (or peer and optional dependencies), development packages in devDependencies.
// Packages that are workspaces of this repository are internal and always allowed.
export async function checkAllowlist(root: string): Promise<CheckResult> {
  const allowlist = parseAllowlist(await readFile(join(root, "dependency-allowlist.json"), "utf8"));
  const { manifests, errors } = await readManifests(root, await listFiles(root));
  const internal = new Set(manifests.flatMap((manifest) => (manifest.name ? [manifest.name] : [])));
  const violations: Violation[] = errors.map((error) => ({ file: error.file, line: 1, rule: RULE, message: error.message }));
  for (const manifest of manifests) violations.push(...checkManifest(manifest, allowlist, internal));
  const count = manifests.length + errors.length;
  return { violations: violations.sort(byLocation), summary: `${count} package.json file${count === 1 ? "" : "s"}` };
}
