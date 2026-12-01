// The guide's marks: `.sandtable/<network>/guide.json`, owner-only. Starting a step records where the
// ledger is, per unit, and makes the step the current one. The file is replaced whole on every
// change, so a crash leaves the old marks or the new ones, and marks survive reloads and daemon
// restarts. A file that cannot be read starts nothing and is never overwritten: the person fixes or
// removes it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { GuideMark } from "../shared/types.ts";
import { replaceFile } from "./files.ts";

export const MARKS_FILE = "guide.json";

const MarksSchema = z.strictObject({
  guideVersion: z.literal(1),
  current: z.string().nullable(),
  marks: z.record(
    z.string(),
    z.strictObject({
      at: z.string(),
      offsets: z.record(z.string(), z.number().int().nonnegative()),
    }),
  ),
});
export type Marks = z.infer<typeof MarksSchema>;

const EMPTY: Marks = { guideVersion: 1, current: null, marks: {} };

export class MarksStore {
  readonly #file: string;
  #marks: Marks = EMPTY;
  #problem: string | null = "the guide's marks have not been read yet";
  // Writes one at a time, in the order they were asked for.
  #writing: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.#file = join(stateDir, MARKS_FILE);
  }

  get file(): string {
    return this.#file;
  }

  // The marks on record. Empty while the file cannot be read: see `problem`.
  get marks(): Readonly<Marks> {
    return this.#problem === null ? this.#marks : EMPTY;
  }

  // Why the file cannot be used, or null.
  get problem(): string | null {
    return this.#problem;
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.#set(EMPTY);
        return;
      }
      this.#fail(`${this.#file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.#fail(`${this.#file} is not JSON. Fix it, or remove it to start the guide's steps over`);
      return;
    }
    const checked = MarksSchema.safeParse(parsed);
    if (!checked.success) {
      this.#fail(`${this.#file} does not hold the guide's marks: ${checked.error.issues[0]?.message ?? "unknown problem"}. Fix it, or remove it`);
      return;
    }
    this.#set(checked.data);
  }

  // Records the step's mark and makes it the current step. Throws while the file cannot be used.
  start(step: string, mark: GuideMark): Promise<Marks> {
    const next = this.#writing.then(async () => {
      if (this.#problem !== null) throw new Error(this.#problem);
      const marks: Marks = { guideVersion: 1, current: step, marks: { ...this.#marks.marks, [step]: mark } };
      await replaceFile(this.#file, `${JSON.stringify(marks, null, 2)}\n`);
      this.#set(marks);
      return marks;
    });
    this.#writing = next.catch(() => undefined);
    return next;
  }

  #set(marks: Marks): void {
    this.#marks = marks;
    this.#problem = null;
  }

  #fail(problem: string): void {
    this.#marks = EMPTY;
    this.#problem = problem;
  }
}
