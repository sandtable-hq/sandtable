// Where Sandtable keeps its files (PLAN.md section 7.1). The spec and the lock sit in the
// developer's project directory and are committed. Everything else is under .sandtable/<network>/,
// which is git-ignored and owner-only.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const SPEC_FILE = "sandtable.json";
export const LOCK_FILE = "sandtable.lock.json";
export const STATE_ROOT = ".sandtable";

export interface ProjectPaths {
  root: string;
  spec: string;
  lock: string;
  stateRoot: string;
}

export interface NetworkPaths {
  // .sandtable/<network>/: generated configuration, state, and the journal.
  dir: string;
  state: string;
  journal: string;
  // Plans the daemon made, with what each was made from, so an operation can resume after a crash.
  plans: string;
  // Held by the one daemon that may change this network.
  guard: string;
  // The running daemon's port and session token, for the CLI. Owner-only.
  daemon: string;
  // The connection contract (model env.ts), as GET /api/env answers it, written by the daemon each
  // time it changes. Owner-only: it holds admin tokens.
  env: string;
}

export function projectPaths(root: string): ProjectPaths {
  return { root, spec: join(root, SPEC_FILE), lock: join(root, LOCK_FILE), stateRoot: join(root, STATE_ROOT) };
}

export function networkPaths(root: string, network: string): NetworkPaths {
  const dir = join(root, STATE_ROOT, network);
  return {
    dir,
    state: join(dir, "state.json"),
    journal: join(dir, "journal.jsonl"),
    plans: join(dir, "plans.json"),
    guard: join(dir, "daemon.lock"),
    daemon: join(dir, "daemon.json"),
    env: join(dir, "env.json"),
  };
}

// The .sandtable/ folder of a project, owner-only, with a .gitignore that ignores everything in it:
// it holds onboarding secrets and the daemon's session token, so nothing in it may be committed,
// whatever the project's own .gitignore says. An existing .gitignore is left as it is.
export async function ensureStateRoot(root: string): Promise<string> {
  const dir = join(root, STATE_ROOT);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(dir, ".gitignore"), "# Written by Sandtable: everything here is local state, and some of it is secret.\n*\n", {
      flag: "wx",
      mode: 0o644,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return dir;
}
