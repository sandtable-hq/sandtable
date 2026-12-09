// The lock, sandtable.lock.json, and the network's state, .sandtable/<network>/state.json. Both are
// validated with the model's schemas when read and when written, and replaced atomically.

import { LockSchema, NetworkStateSchema, type Lock, type NetworkState } from "@sandtable/model";
import { JsonFile, PRIVATE_FILE_MODE, PUBLIC_FILE_MODE, ensurePrivateDir } from "./files.ts";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";

export function lockFile(path: string): JsonFile<Lock> {
  return new JsonFile(path, LockSchema, PUBLIC_FILE_MODE);
}

// State holds onboarding secrets: owner-only, in an owner-only directory.
export class StateFile {
  readonly #file: JsonFile<NetworkState>;

  constructor(path: string) {
    this.#file = new JsonFile(path, NetworkStateSchema, PRIVATE_FILE_MODE);
  }

  get path(): string {
    return this.#file.path;
  }

  // Null when the network was never created.
  read(): Promise<NetworkState | null> {
    return this.#file.read();
  }

  async write(state: NetworkState): Promise<void> {
    await ensurePrivateDir(dirname(this.#file.path));
    await this.#file.write(state);
  }
  // After the network is destroyed: read() answers null again, as before it was created.
  async remove(): Promise<void> {
    await rm(this.#file.path, { force: true });
  }
}
