// Where an example in the home came from: `.sandtable/source.json` in its folder, written once it is
// cloned or downloaded. Its .sandtable folder is git-ignored and owner-only (store ensureStateRoot),
// so the marker never shows in the clone's own git status. A second open of the same source finds the
// folder by it and reuses it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PUBLIC_FILE_MODE, STATE_ROOT, ensureStateRoot, writeFileAtomic } from "@sandtable/store";
import { sameRemote, type Source } from "./source.ts";

export const MARKER_FILE = "source.json";

const MarkerSchema = z.strictObject({
  sourceVersion: z.literal(1),
  kind: z.enum(["git", "spec-url", "bundled"]),
  // The repository, the spec URL, or the bundled example's name.
  url: z.string().min(1),
  ref: z.string().nullable(),
  // What the person gave, as the recent list shows it.
  text: z.string(),
  at: z.string(),
});
export type SourceMarker = z.infer<typeof MarkerSchema>;

export function markerPath(folder: string): string {
  return join(folder, STATE_ROOT, MARKER_FILE);
}

// The marker, or null when there is none or it cannot be read: such a folder is not one this source
// made, and is never reused or written over.
export async function readMarker(folder: string): Promise<SourceMarker | null> {
  try {
    const parsed = MarkerSchema.safeParse(JSON.parse(await readFile(markerPath(folder), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeMarker(folder: string, source: Exclude<Source, { kind: "folder" }>, at: Date): Promise<void> {
  await ensureStateRoot(folder);
  const marker: SourceMarker = {
    sourceVersion: 1,
    kind: source.kind,
    url: source.kind === "bundled" ? source.name : source.url,
    ref: source.kind === "git" ? source.ref : null,
    text: source.text,
    at: at.toISOString(),
  };
  await writeFileAtomic(markerPath(folder), `${JSON.stringify(marker, null, 2)}\n`, PUBLIC_FILE_MODE);
}

// Whether the marker says the folder came from this source: the same kind, the same repository,
// spec URL, or bundled example, and the same ref.
export function markerMatches(marker: SourceMarker, source: Source): boolean {
  if (source.kind === "folder" || marker.kind !== source.kind) return false;
  if (source.kind === "git") return sameRemote(marker.url, source.url) && marker.ref === source.ref;
  if (source.kind === "bundled") return marker.url === source.name;
  return marker.url === source.url;
}
