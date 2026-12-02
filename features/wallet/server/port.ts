// The wallet's port, kept in `.sandtable/<network>/wallet.json` (owner-only, replaced whole), so the
// URL a dApp was given stays the same across Sandtable's restarts. The first start lets the operating
// system pick a free port on 127.0.0.1 and records it. A file that cannot be read is never
// overwritten: the wallet stays off until the person fixes or removes it, as the apps feature does
// with its approval file.

import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

export const WALLET_FILE = "wallet.json";

const WalletFileSchema = z.strictObject({
  walletVersion: z.literal(1),
  port: z.number().int().min(1).max(65535),
});
export type WalletFile = z.infer<typeof WalletFileSchema>;

export function walletFileOf(stateDir: string): string {
  return join(stateDir, WALLET_FILE);
}

// The recorded port, null when there is no file yet, or why the file cannot be used.
export async function readPort(file: string): Promise<{ port: number | null } | { problem: string }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { port: null };
    return { problem: `${file} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: `${file} is not JSON. Fix it, or remove it to have the wallet pick a new port` };
  }
  const checked = WalletFileSchema.safeParse(parsed);
  if (!checked.success)
    return {
      problem: `${file} is not the wallet's file: ${checked.error.issues[0]?.message ?? "unknown problem"}. Fix it, or remove it to have the wallet pick a new port`,
    };
  return { port: checked.data.port };
}

// Replaces the file whole, readable by the person only.
export async function writePort(file: string, port: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ walletVersion: 1, port } satisfies WalletFile, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    // The process umask may have narrowed the mode given to writeFile.
    await chmod(temporary, 0o600);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
