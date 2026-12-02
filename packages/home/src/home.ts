// The Sandtable home: one folder for what Sandtable fetches for the person, ~/Sandtable by default,
// or SANDTABLE_HOME.
//
//   cache/sha256/      every file named by URL, kept by its checksum, read-only

import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const HOME_ENV = "SANDTABLE_HOME";
export const DEFAULT_HOME_NAME = "Sandtable";

export interface HomePaths {
  home: string;
  cache: string;
}

// SANDTABLE_HOME, made absolute against `cwd`, or ~/Sandtable.
export function sandtableHome(env: Readonly<Record<string, string | undefined>> = process.env, cwd = process.cwd()): string {
  const given = env[HOME_ENV];
  return given !== undefined && given.trim() !== "" ? resolve(cwd, given) : join(homedir(), DEFAULT_HOME_NAME);
}

export function homePaths(home: string): HomePaths {
  return { home, cache: join(home, "cache", "sha256") };
}
