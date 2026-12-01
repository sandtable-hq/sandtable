// The approval on record: `.sandtable/<network>/trust.json`, owner-only. It holds the fingerprint
// the person approved, when, and the entries it was made of, so a change can be named. It is
// replaced whole on every approval, so a crash leaves the old file or the new one. A file that
// cannot be read approves nothing and is never overwritten: the person fixes or removes it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { replaceFile } from "./files.ts";

export const TRUST_FILE = "trust.json";

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

const TrustSchema = z.strictObject({
  trustVersion: z.literal(1),
  fingerprint: sha256Hex,
  approvedAt: z.string(),
  entries: z.record(z.string(), z.string()),
});
export type Trust = z.infer<typeof TrustSchema>;

export class TrustStore {
  readonly #file: string;
  #trust: Trust | null = null;
  #problem: string | null = "the approval file has not been read yet";

  constructor(stateDir: string) {
    this.#file = join(stateDir, TRUST_FILE);
  }

  get file(): string {
    return this.#file;
  }

  // The approval on record, or null.
  get trust(): Trust | null {
    return this.#problem === null ? this.#trust : null;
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
        this.#set(null);
        return;
      }
      this.#fail(`${this.#file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.#fail(`${this.#file} is not JSON. Fix it, or remove it and approve the example again`);
      return;
    }
    const checked = TrustSchema.safeParse(parsed);
    if (!checked.success) {
      this.#fail(
        `${this.#file} is not an approval file: ${checked.error.issues[0]?.message ?? "unknown problem"}. Fix it, or remove it and approve the example again`,
      );
      return;
    }
    this.#set(checked.data);
  }

  async approve(fingerprint: string, entries: Record<string, string>, at: Date): Promise<Trust> {
    if (this.#problem !== null) throw new Error(this.#problem);
    const trust: Trust = { trustVersion: 1, fingerprint, approvedAt: at.toISOString(), entries };
    await replaceFile(this.#file, `${JSON.stringify(trust, null, 2)}\n`);
    this.#set(trust);
    return trust;
  }

  #set(trust: Trust | null): void {
    this.#trust = trust;
    this.#problem = null;
  }

  #fail(problem: string): void {
    this.#trust = null;
    this.#problem = problem;
  }
}
