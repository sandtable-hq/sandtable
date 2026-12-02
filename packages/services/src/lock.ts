// The lock, sandtable.lock.json (PLAN.md sections 10.2 and 15): the daemon records port blocks as
// units are created and forgotten, and each seed DAR's checksum and main package when a plan is made.
// A lock that cannot be read is never overwritten.

import { canonicalJson, type Lock } from "@sandtable/model";
import { lockFile } from "@sandtable/store";
import { SANDTABLE_VERSION, type NetworkContext } from "./context.ts";
import { messageOf } from "./errors.ts";

export function newLock(ctx: Pick<NetworkContext, "stack">): Lock {
  return {
    lockVersion: 1,
    sandtable: SANDTABLE_VERSION,
    stack: { id: ctx.stack.manifest.id, manifest: ctx.stack.sha256 },
    images: {},
    portBlocks: {},
    dars: {},
  };
}

// Reads the lock, or a new one, applies the change, and writes it when something changed. Returns
// the lock before the change, or null when there was none or it could not be read.
export async function updateLock(ctx: Pick<NetworkContext, "stack" | "project" | "log">, change: (lock: Lock) => Lock): Promise<Lock | null> {
  const file = lockFile(ctx.project.lock);
  let lock: Lock | null;
  try {
    lock = await file.read();
  } catch (error) {
    ctx.log(`not updating the lock: ${messageOf(error)}`);
    return null;
  }
  // A v5 lock's app ports are dropped (model LockSchema).
  const { apps: _legacy, ...next } = change(lock ?? newLock(ctx));
  if (lock === null || canonicalJson(lock) !== canonicalJson(next)) await file.write(next);
  return lock;
}
