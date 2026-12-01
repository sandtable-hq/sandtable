// The examples the person opened, newest first: `recent.json` in the home, readable by them only.
// `sandtable open` records each example it opens, and the Examples screen each one it prepares.
// `sandtable open` without an argument offers them, and `sandtable examples` lists them.
//
// A list that cannot be read is unknown, never empty, and is never written over: the person fixes or
// removes it. Two writers at once may lose one entry, never the file: it is replaced whole.

import { mkdir, readFile } from "node:fs/promises";
import { z } from "zod";
import { PRIVATE_FILE_MODE, writeFileAtomic } from "@sandtable/store";
import { HomeError, messageOf } from "./errors.ts";
import { homePaths } from "./home.ts";

export const RECENT_LIMIT = 50;

export const RECENT_EVENTS = ["opened", "prepared"] as const;
export type RecentEvent = (typeof RECENT_EVENTS)[number];

const RecentExampleSchema = z.strictObject({
  // The example's folder, absolute.
  folder: z.string().min(1),
  // Where it came from: the git URL or spec URL as given, or the folder itself.
  source: z.string().min(1),
  // The spec's network name when it was recorded, or null when the spec could not be read.
  network: z.string().nullable(),
  at: z.string(),
  // opened: by `sandtable open`. prepared: fetched and reviewed from the Examples screen, not started.
  event: z.enum(RECENT_EVENTS),
});
export type RecentExample = z.infer<typeof RecentExampleSchema>;

const RecentFileSchema = z.strictObject({ recentVersion: z.literal(1), examples: z.array(RecentExampleSchema) });

export class RecentUnreadable extends HomeError {
  constructor(message: string) {
    super(message);
    this.name = "RecentUnreadable";
  }
}

// The list, newest first: empty when there is no file yet. Throws RecentUnreadable when the file
// cannot be read or is not a list of examples.
export async function readRecent(home: string): Promise<RecentExample[]> {
  const file = homePaths(home).recent;
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new RecentUnreadable(`${file} cannot be read: ${messageOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RecentUnreadable(`${file} is not JSON. Fix it, or remove it to start the list again`);
  }
  const checked = RecentFileSchema.safeParse(parsed);
  if (!checked.success) throw new RecentUnreadable(`${file} is not a list of examples. Fix it, or remove it to start the list again`);
  return checked.data.examples;
}

// Puts the example first, replacing an earlier entry for the same folder, and keeps RECENT_LIMIT.
export async function recordRecent(home: string, entry: Omit<RecentExample, "at">, at = new Date()): Promise<RecentExample[]> {
  const known = await readRecent(home);
  const next = [{ ...entry, at: at.toISOString() }, ...known.filter((item) => item.folder !== entry.folder)].slice(0, RECENT_LIMIT);
  // The home may be a folder of the person's own (SANDTABLE_HOME): its mode is left as it is. The
  // file itself is owner-only.
  await mkdir(home, { recursive: true });
  await writeFileAtomic(homePaths(home).recent, `${JSON.stringify({ recentVersion: 1, examples: next }, null, 2)}\n`, PRIVATE_FILE_MODE);
  return next;
}
