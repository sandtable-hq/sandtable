// The spec, sandtable.json. Read with the model's parseSpec, so every problem is kept with its path.
// The daemon edits the spec as written, the raw JSON, so defaults the developer left out stay out.

import { parseSpec, revisionOf, type NetworkSpec, type Problem } from "@sandtable/model";
import { PUBLIC_FILE_MODE, readTextIfExists, toJsonText, writeFileAtomic } from "./files.ts";

export type SpecRead =
  | {
      ok: true;
      spec: NetworkSpec;
      // The file's JSON as written: the daemon applies changes to this, not to the parsed spec.
      raw: unknown;
      // Hash of the canonical parsed spec. Whitespace, key order, and defaults written out do not
      // change it.
      revision: string;
    }
  | { ok: false; problems: Problem[]; raw: unknown };

export async function parseSpecText(text: string): Promise<SpecRead> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, raw: undefined, problems: [{ path: "", message: `not JSON: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  return checkSpec(raw);
}

export async function checkSpec(raw: unknown): Promise<SpecRead> {
  const parsed = parseSpec(raw);
  if (!parsed.ok) return { ok: false, raw, problems: parsed.problems };
  return { ok: true, raw, spec: parsed.value, revision: await revisionOf(parsed.value) };
}

// A missing file is reported as a problem, like any other reason the spec cannot be used.
export async function readSpec(path: string): Promise<SpecRead> {
  const text = await readTextIfExists(path);
  if (text === null) return { ok: false, raw: undefined, problems: [{ path: "", message: `${path} does not exist` }] };
  return parseSpecText(text);
}

// Writes the spec as the developer would: two-space indentation and a final newline.
export async function writeSpec(path: string, raw: unknown): Promise<void> {
  await writeFileAtomic(path, toJsonText(raw), PUBLIC_FILE_MODE);
}
