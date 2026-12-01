// The guard file (PLAN.md section 7.4): one daemon per network directory. It holds the daemon's
// process id and start time. A guard whose process is gone is stale and is replaced.

import { open, readFile, unlink } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { dirname } from "node:path";
import { z } from "zod";
import { PRIVATE_FILE_MODE, ensurePrivateDir, isNotFound } from "./files.ts";

const GuardInfoSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
  hostname: z.string(),
  // When the machine last booted. A guard from before a reboot is stale even when its process id is
  // in use again. Guards written before this field have none.
  bootedAt: z.string().optional(),
});
export type GuardInfo = z.infer<typeof GuardInfoSchema>;

export class GuardHeldError extends Error {
  readonly holder: GuardInfo;
  constructor(path: string, holder: GuardInfo) {
    super(`another daemon (process ${holder.pid}, started ${holder.startedAt}) holds ${path}`);
    this.name = "GuardHeldError";
    this.holder = holder;
  }
}

export interface GuardOptions {
  pid?: number;
  now?: () => Date;
  // Whether a process with this id runs. Defaults to signal 0, which checks without signalling.
  isAlive?: (pid: number) => boolean;
  // When the machine booted. Defaults to now minus the system's uptime.
  bootedAt?: () => Date;
}

// Boot times read at different moments differ by rounding; a reboot moves them by far more.
const SAME_BOOT_MS = 60_000;

export function systemBootedAt(): Date {
  return new Date(Date.now() - uptime() * 1000);
}

export interface Guard {
  readonly path: string;
  readonly info: GuardInfo;
  // Removes the guard if it is still this one.
  release(): Promise<void>;
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readHolder(path: string): Promise<GuardInfo | null | "missing"> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return "missing";
    throw error;
  }
  try {
    const parsed = GuardInfoSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function acquireGuard(path: string, options: GuardOptions = {}): Promise<Guard> {
  const isAlive = options.isAlive ?? processIsAlive;
  const booted = (options.bootedAt ?? systemBootedAt)();
  const info: GuardInfo = {
    pid: options.pid ?? process.pid,
    startedAt: (options.now ?? (() => new Date()))().toISOString(),
    hostname: hostname(),
    bootedAt: booted.toISOString(),
  };
  // A guard written before the machine last booted is stale: its process cannot still run, even
  // if another process now has its id.
  const sinceBoot = (holder: GuardInfo): boolean => holder.bootedAt === undefined || Math.abs(Date.parse(holder.bootedAt) - booted.getTime()) <= SAME_BOOT_MS;
  await ensurePrivateDir(dirname(path));
  // A later attempt follows the removal of a stale guard, or a guard that vanished meanwhile.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const handle = await open(path, "wx", PRIVATE_FILE_MODE);
      try {
        await handle.writeFile(`${JSON.stringify(info)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return {
        path,
        info,
        release: async () => {
          const holder = await readHolder(path);
          if (holder !== "missing" && holder !== null && holder.pid === info.pid && holder.startedAt === info.startedAt) {
            await unlink(path).catch(() => undefined);
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const holder = await readHolder(path);
    if (holder === "missing") continue;
    // A guard from another machine sharing the directory cannot be checked: it is respected.
    if (holder !== null && (holder.hostname !== info.hostname || (sinceBoot(holder) && isAlive(holder.pid)))) throw new GuardHeldError(path, holder);
    // Stale or unreadable: its process is gone, or it was never finished.
    await unlink(path).catch((unlinkError: unknown) => {
      if (!isNotFound(unlinkError)) throw unlinkError;
    });
  }
  throw new Error(`could not take ${path}: it keeps being replaced`);
}
