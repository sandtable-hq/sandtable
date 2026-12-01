// File helpers every store uses: atomic replacement, owner-only directories, and reads that tell a
// missing file apart from a broken one.

import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { z } from "zod";

// Owner-only: state holds onboarding secrets, and the daemon file holds the session token.
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;
// The spec and the lock are committed and read by editors.
export const PUBLIC_FILE_MODE = 0o644;

export interface FileProblem {
  // Dotted path inside the document, empty for the whole file.
  path: string;
  message: string;
}

// A file exists but cannot be used. Readers never treat a broken file as a missing one.
export class InvalidFileError extends Error {
  readonly file: string;
  readonly problems: FileProblem[];
  constructor(file: string, problems: FileProblem[]) {
    super(`${file} is not valid: ${problems.map((problem) => (problem.path === "" ? problem.message : `${problem.path}: ${problem.message}`)).join("; ")}`);
    this.name = "InvalidFileError";
    this.file = file;
    this.problems = problems;
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

// Creates the directory and its parents, and makes the directory itself owner-only.
export async function ensurePrivateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: PRIVATE_DIR_MODE });
  await chmod(path, PRIVATE_DIR_MODE);
}

// Replaces a file atomically: writes a temporary file next to it, flushes it to disk, renames it
// over the target, and flushes the directory, so a crash leaves either the old or the new content.
export async function writeFileAtomic(path: string, content: string, mode: number): Promise<void> {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", mode);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    // The process umask may have narrowed the mode given to open.
    await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(directory);
}

async function syncDirectory(directory: string): Promise<void> {
  let handle;
  try {
    handle = await open(directory, "r");
    await handle.sync();
  } catch {
    // Some platforms refuse to flush a directory. The rename is still atomic there.
  } finally {
    await handle?.close();
  }
}

// Parses JSON text and validates it. Problems carry the path inside the document.
export function parseJsonFile<T>(file: string, text: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new InvalidFileError(file, [{ path: "", message: `not JSON: ${error instanceof Error ? error.message : String(error)}` }]);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new InvalidFileError(
      file,
      result.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
    );
  }
  return result.data;
}

export function toJsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// A JSON document with a schema: read returns null when the file does not exist and throws
// InvalidFileError when it exists but does not match. Writes are validated and atomic.
export class JsonFile<T> {
  readonly path: string;
  readonly #schema: z.ZodType<T>;
  readonly #mode: number;

  constructor(path: string, schema: z.ZodType<T>, mode: number) {
    this.path = path;
    this.#schema = schema;
    this.#mode = mode;
  }

  async read(): Promise<T | null> {
    const text = await readTextIfExists(this.path);
    if (text === null) return null;
    return parseJsonFile(this.path, text, this.#schema);
  }

  async write(value: T): Promise<void> {
    // Writing something the schema rejects is a bug in the caller, never a state to persist.
    const checked = this.#schema.safeParse(value);
    if (!checked.success) {
      throw new InvalidFileError(
        this.path,
        checked.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
      );
    }
    await writeFileAtomic(this.path, toJsonText(value), this.#mode);
  }
}
