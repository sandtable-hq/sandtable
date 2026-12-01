// The agents file: one entry per agent, with the sha256 of its token, never the token. It lives in
// the network's state folder, owner-only, and is replaced whole on every change, so a crash leaves
// the old file or the new one. A file that cannot be read lets nobody in and is never overwritten:
// the person fixes or removes it.

import { createHash, randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AGENT_ACCESS, type AgentAccess } from "@sandtable/model";
import { AGENT_NAME, type AgentInfo } from "../shared/types.ts";

export const AGENTS_FILE = "agents.json";

const EntrySchema = z.object({
  name: z.string().regex(AGENT_NAME),
  access: z.enum(AGENT_ACCESS),
  createdAt: z.string(),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/),
  tokenHint: z.string(),
});
type Entry = z.infer<typeof EntrySchema>;
const FileSchema = z.object({ agents: z.array(EntrySchema) });

// Tokens start with this, so a leaked one is recognizable.
export const TOKEN_PREFIX = "sta_";

export function newAgentToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

function hashOf(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export class AgentStoreError extends Error {
  readonly kind: "exists" | "missing" | "unreadable";
  constructor(kind: "exists" | "missing" | "unreadable", message: string) {
    super(message);
    this.name = "AgentStoreError";
    this.kind = kind;
  }
}

export interface AgentStoreOptions {
  dir: string;
  now?: () => Date;
  newToken?: () => string;
}

export class AgentStore {
  readonly #file: string;
  readonly #now: () => Date;
  readonly #newToken: () => string;
  #entries: Entry[] = [];
  #byHash = new Map<string, Entry>();
  #lastUsed = new Map<string, string>();
  #problem: string | null = "the agents file has not been read yet";
  // Changes run one at a time, each on the entries the one before left.
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: AgentStoreOptions) {
    this.#file = join(options.dir, AGENTS_FILE);
    this.#now = options.now ?? (() => new Date());
    this.#newToken = options.newToken ?? newAgentToken;
  }

  get file(): string {
    return this.#file;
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
        this.#set([]);
        return;
      }
      this.#fail(`${this.#file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.#fail(`${this.#file} is not JSON. Fix it, or remove it to start with no agents`);
      return;
    }
    const checked = FileSchema.safeParse(parsed);
    if (!checked.success) {
      this.#fail(`${this.#file} is not an agents file: ${checked.error.issues[0]?.message ?? "unknown problem"}. Fix it, or remove it to start with no agents`);
      return;
    }
    this.#set(checked.data.agents);
  }

  list(): AgentInfo[] {
    return this.#entries.map((entry) => this.#info(entry));
  }

  // The agent the token belongs to. Answered from memory, on every request that carries a token
  // other than the session's.
  verify(token: string): { name: string; access: AgentAccess } | null {
    if (this.#problem !== null || !token.startsWith(TOKEN_PREFIX)) return null;
    const entry = this.#byHash.get(hashOf(token));
    if (entry === undefined) return null;
    this.#lastUsed.set(entry.name, this.#now().toISOString());
    return { name: entry.name, access: entry.access };
  }

  add(name: string, access: AgentAccess): Promise<{ agent: AgentInfo; token: string }> {
    return this.#change(() => {
      if (this.#entries.some((entry) => entry.name === name))
        throw new AgentStoreError("exists", `An agent named ${name} exists. Revoke it first to give it a new token, or pick another name`);
      const token = this.#newToken();
      const entry: Entry = { name, access, createdAt: this.#now().toISOString(), tokenSha256: hashOf(token), tokenHint: token.slice(-4) };
      return { entries: [...this.#entries, entry], result: { agent: this.#info(entry), token } };
    });
  }

  revoke(name: string): Promise<AgentInfo> {
    return this.#change(() => {
      const entry = this.#entries.find((candidate) => candidate.name === name);
      if (entry === undefined) throw new AgentStoreError("missing", `There is no agent named ${name}`);
      return { entries: this.#entries.filter((candidate) => candidate !== entry), result: this.#info(entry) };
    });
  }

  #change<T>(make: () => { entries: Entry[]; result: T }): Promise<T> {
    const run = this.#queue.then(async () => {
      if (this.#problem !== null) throw new AgentStoreError("unreadable", this.#problem);
      const { entries, result } = make();
      await this.#write(entries);
      this.#set(entries);
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  // Written beside the file, owner-only, then renamed over it.
  async #write(entries: Entry[]): Promise<void> {
    const temporary = `${this.#file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify({ agents: entries }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await rename(temporary, this.#file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  #set(entries: Entry[]): void {
    this.#entries = entries;
    this.#byHash = new Map(entries.map((entry) => [entry.tokenSha256, entry]));
    for (const name of [...this.#lastUsed.keys()]) if (!entries.some((entry) => entry.name === name)) this.#lastUsed.delete(name);
    this.#problem = null;
  }

  #fail(problem: string): void {
    this.#entries = [];
    this.#byHash.clear();
    this.#problem = problem;
  }

  #info(entry: Entry): AgentInfo {
    return {
      name: entry.name,
      access: entry.access,
      createdAt: entry.createdAt,
      lastUsedAt: this.#lastUsed.get(entry.name) ?? null,
      tokenHint: entry.tokenHint,
    };
  }
}
