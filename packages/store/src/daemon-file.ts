// .sandtable/<network>/daemon.json: where the running daemon listens and its session token. The
// daemon writes it after it starts listening and removes it when it stops. The CLI reads it to reach
// the daemon. Owner-only, because the token lets anyone who has it drive the network.

import { unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { JsonFile, PRIVATE_FILE_MODE, ensurePrivateDir, isNotFound } from "./files.ts";

export const DaemonInfoSchema = z.strictObject({
  pid: z.number().int().positive(),
  network: z.string().min(1),
  // Always on 127.0.0.1.
  port: z.number().int().min(1).max(65535),
  url: z.string().min(1),
  token: z.string().min(16),
  startedAt: z.string(),
});
export type DaemonInfo = z.infer<typeof DaemonInfoSchema>;

export function daemonFile(path: string): JsonFile<DaemonInfo> {
  return new JsonFile(path, DaemonInfoSchema, PRIVATE_FILE_MODE);
}

export async function writeDaemonInfo(path: string, info: DaemonInfo): Promise<void> {
  await ensurePrivateDir(dirname(path));
  await daemonFile(path).write(info);
}

export function readDaemonInfo(path: string): Promise<DaemonInfo | null> {
  return daemonFile(path).read();
}

export async function removeDaemonInfo(path: string): Promise<void> {
  await unlink(path).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
  });
}
