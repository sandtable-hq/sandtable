// The Sandtable home (PLAN.md section 22, question 5): one folder for what Sandtable fetches for the
// person, ~/Sandtable by default, or SANDTABLE_HOME.
//
//   examples/<name>/   an example cloned with git or downloaded from a spec URL
//   cache/sha256/      every file named by URL, kept by its checksum, read-only
//   recent.json        the examples opened, newest first (recent.ts)

import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const HOME_ENV = "SANDTABLE_HOME";
export const DEFAULT_HOME_NAME = "Sandtable";

export interface HomePaths {
  home: string;
  examples: string;
  cache: string;
  recent: string;
}

// SANDTABLE_HOME, made absolute against `cwd`, or ~/Sandtable.
export function sandtableHome(env: Readonly<Record<string, string | undefined>> = process.env, cwd = process.cwd()): string {
  const given = env[HOME_ENV];
  return given !== undefined && given.trim() !== "" ? resolve(cwd, given) : join(homedir(), DEFAULT_HOME_NAME);
}

export function homePaths(home: string): HomePaths {
  return { home, examples: join(home, "examples"), cache: join(home, "cache", "sha256"), recent: join(home, "recent.json") };
}

// A folder as a word of a shell command: as it is when it needs no quotes, in single quotes otherwise.
export function shellWord(text: string): string {
  if (/^[A-Za-z0-9_./~:@%+=,-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

// The command that opens an example's folder.
export function openCommand(folder: string): string {
  return `sandtable open ${shellWord(folder)}`;
}
