// The journal, .sandtable/<network>/journal.jsonl (PLAN.md sections 7.1 and 7.5): one JSON entry per
// line, appended and flushed to disk before the step it records begins. Operations are
// reconstructed from it after a crash.
//
// A crash in the middle of an append can leave a torn last line. Reading skips it, and opening the
// journal for writing cuts it off, so the next entry starts on a line of its own.

import { JournalEntrySchema, type JournalEntry } from "@sandtable/model";
import { open, truncate, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { PRIVATE_FILE_MODE, ensurePrivateDir, readTextIfExists } from "./files.ts";

export interface JournalRead {
  entries: JournalEntry[];
  // True when the last line was incomplete and was skipped.
  tornTail: boolean;
  // Complete lines that could not be read. They are skipped, never guessed at.
  problems: { line: number; message: string }[];
}

function parseLine(line: string): { ok: true; entry: JournalEntry } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (error) {
    return { ok: false, message: `not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const result = JournalEntrySchema.safeParse(raw);
  if (!result.success) return { ok: false, message: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  return { ok: true, entry: result.data };
}

export function parseJournal(text: string): JournalRead {
  const read: JournalRead = { entries: [], tornTail: false, problems: [] };
  if (text === "") return read;
  const lines = text.split("\n");
  // Text that ends with a newline splits into a last empty element. Otherwise the last element is
  // a line whose append did not finish.
  const last = lines.pop() ?? "";
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    const parsed = parseLine(line);
    if (parsed.ok) read.entries.push(parsed.entry);
    else read.problems.push({ line: index + 1, message: parsed.message });
  });
  if (last !== "") {
    const parsed = parseLine(last);
    // A complete entry whose newline was not written yet is still an entry.
    if (parsed.ok) read.entries.push(parsed.entry);
    else read.tornTail = true;
  }
  return read;
}

export async function readJournal(path: string): Promise<JournalRead> {
  const text = await readTextIfExists(path);
  return parseJournal(text ?? "");
}

// Appends entries one at a time, each flushed to disk before append resolves.
export class JournalWriter {
  readonly path: string;
  readonly #handle: FileHandle;
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  private constructor(path: string, handle: FileHandle) {
    this.path = path;
    this.#handle = handle;
  }

  static async open(path: string): Promise<JournalWriter> {
    await ensurePrivateDir(dirname(path));
    await repairTail(path);
    const handle = await open(path, "a", PRIVATE_FILE_MODE);
    return new JournalWriter(path, handle);
  }

  append(entry: JournalEntry): Promise<void> {
    if (this.#closed) return Promise.reject(new Error(`journal ${this.path} is closed`));
    // An entry the schema rejects would make the journal unreadable for the next resume.
    const checked = JournalEntrySchema.safeParse(entry);
    if (!checked.success) return Promise.reject(new Error(`invalid journal entry: ${checked.error.message}`));
    const line = `${JSON.stringify(checked.data)}\n`;
    const next = this.#queue.then(async () => {
      await this.#handle.write(line);
      await this.#handle.sync();
    });
    // A failed append does not block later ones; the caller of the failed one sees its error.
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#queue;
    await this.#handle.close();
  }
}

// Cuts off a torn last line, or ends a complete last entry with its missing newline.
async function repairTail(path: string): Promise<void> {
  const text = await readTextIfExists(path);
  if (text === null || text === "" || text.endsWith("\n")) return;
  const cut = text.lastIndexOf("\n") + 1;
  const tail = text.slice(cut);
  if (parseLine(tail).ok) {
    const handle = await open(path, "a");
    try {
      await handle.write("\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    return;
  }
  await truncate(path, Buffer.byteLength(text.slice(0, cut), "utf8"));
}
