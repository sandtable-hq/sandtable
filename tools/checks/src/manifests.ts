import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";

export interface Manifest {
  // Repository-relative path of the package.json.
  file: string;
  // Repository-relative directory of the package, "" for the root.
  directory: string;
  text: string;
  name: string | undefined;
  data: Record<string, unknown>;
}

export interface ManifestError {
  file: string;
  message: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads every package.json among `files`. A file that cannot be parsed is returned as an error, never
// skipped, so a broken manifest fails the check instead of hiding its dependencies.
export async function readManifests(root: string, files: readonly string[]): Promise<{ manifests: Manifest[]; errors: ManifestError[] }> {
  const manifests: Manifest[] = [];
  const errors: ManifestError[] = [];
  for (const file of files) {
    if (posix.basename(file) !== "package.json") continue;
    const text = await readFile(join(root, file), "utf8");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      errors.push({ file, message: `cannot parse: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    if (!isRecord(data)) {
      errors.push({ file, message: "is not a JSON object" });
      continue;
    }
    const directory = posix.dirname(file);
    manifests.push({ file, directory: directory === "." ? "" : directory, text, name: typeof data.name === "string" ? data.name : undefined, data });
  }
  return { manifests, errors };
}

// "@scope/name/sub/path" -> ["@scope/name", "sub/path"], "name/sub" -> ["name", "sub"].
export function splitSpecifier(specifier: string): [string, string] {
  const parts = specifier.split("/");
  const count = specifier.startsWith("@") ? 2 : 1;
  return [parts.slice(0, count).join("/"), parts.slice(count).join("/")];
}

function pickCondition(entry: unknown): string | undefined {
  let current = entry;
  for (let depth = 0; depth < 5 && isRecord(current); depth++) {
    current = current.import ?? current.default ?? current.node ?? current.types ?? Object.values(current)[0];
  }
  return typeof current === "string" ? current : undefined;
}

// Where a subpath of a workspace package points, following simple "exports" maps, including one "*".
// Falls back to the subpath itself, which is right for packages that export their sources as laid out,
// and to the package directory with a trailing "/" when there is neither.
export function resolveWorkspaceSubpath(manifest: Manifest, subpath: string): string {
  const key = subpath ? `./${subpath}` : ".";
  const exportsField = manifest.data.exports;
  let target: string | undefined;
  if (typeof exportsField === "string" || (isRecord(exportsField) && !Object.keys(exportsField).some((name) => name.startsWith(".")))) {
    if (key === ".") target = pickCondition(exportsField);
  } else if (isRecord(exportsField)) {
    if (key in exportsField) {
      target = pickCondition(exportsField[key]);
    } else {
      for (const [pattern, entry] of Object.entries(exportsField)) {
        const star = pattern.indexOf("*");
        if (star === -1) continue;
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (key.startsWith(prefix) && key.endsWith(suffix) && key.length >= prefix.length + suffix.length) {
          const matched = key.slice(prefix.length, key.length - suffix.length);
          target = pickCondition(entry)?.replaceAll("*", matched);
          break;
        }
      }
    }
  } else if (key === "." && typeof manifest.data.main === "string") {
    target = manifest.data.main;
  }
  const path = target ?? subpath;
  return path ? posix.normalize(posix.join(manifest.directory, path)) : `${manifest.directory}/`;
}
