// Writing and reading the network's generated files. Writes replace a file in one rename, so a crash
// never leaves half a file behind.

import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { GeneratedFile } from "@sandtable/model";

// Owner-only for files that hold secrets. Node configuration is mounted into containers that run as
// another user, so it stays readable.
export function modeOf(file: Pick<GeneratedFile, "private">): number {
  return file.private ? 0o600 : 0o644;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "ENOENT";
}

// True when the file exists with exactly this content and mode. A missing file is false; any other
// error is thrown, so a caller can report it as unknown.
export async function fileMatches(path: string, content: string, mode: number): Promise<boolean> {
  try {
    const [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    return text === content && (info.mode & 0o777) === mode;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

export async function writeAtomic(path: string, content: string, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { mode });
  // The process's umask may have narrowed the mode.
  await chmod(temporary, mode);
  await rename(temporary, path);
}

// Parsed JSON, or null when the file does not exist.
export async function readJsonIfPresent(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  return JSON.parse(text) as unknown;
}
