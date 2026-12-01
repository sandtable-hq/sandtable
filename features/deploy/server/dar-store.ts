// Uploaded DARs, kept under the network's state directory by checksum (PLAN.md section 7.6):
//
//   .sandtable/<network>/dars/<sha256>.dar   the bytes, written once
//   .sandtable/<network>/dars/index.json     what is known about each: name, source, packages
//
// The state directory is not committed. The index is replaced atomically, and writes to it are
// serialized. A file that cannot be read is an error, never an empty store.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { StoredDar } from "../shared/types.ts";

export interface DarStore {
  // The directory the bytes are written to.
  readonly dir: string;
  // Writes the bytes under their checksum unless they are there. Returns the checksum and the file.
  put(bytes: Uint8Array): Promise<{ sha256: string; file: string }>;
  list(): Promise<StoredDar[]>;
  get(sha256: string): Promise<StoredDar | null>;
  save(record: StoredDar): Promise<void>;
}

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const packageRef = z.strictObject({ packageId: z.string(), name: z.string().nullable(), version: z.string().nullable() });

const StoredDarSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  fileName: z.string(),
  source: z.union([z.strictObject({ kind: z.literal("upload") }), z.strictObject({ kind: z.literal("path"), path: z.string() })]),
  storedPath: z.string(),
  specPath: z.string(),
  firstUploadedAt: z.string(),
  lastUploadedAt: z.string(),
  uploadedTo: z.array(z.string()),
  mainPackage: z
    .strictObject({
      packageId: z.string(),
      name: z.string().nullable(),
      version: z.string().nullable(),
      basis: z.enum(["file-name", "only-new-package", "lock", "dar"]),
    })
    .nullable(),
  packages: z.array(packageRef),
});

const IndexSchema = z.strictObject({ version: z.literal(1), dars: z.array(StoredDarSchema) });

export function createFileDarStore(dir: string): DarStore {
  const indexFile = join(dir, "index.json");
  // Every write to the index waits for the one before it.
  let queue: Promise<unknown> = Promise.resolve();

  async function readIndex(): Promise<StoredDar[]> {
    let text: string;
    try {
      text = await readFile(indexFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const parsed = IndexSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`${indexFile} is not a DAR index: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    return parsed.data.dars;
  }

  async function writeIndex(dars: StoredDar[]): Promise<void> {
    await mkdir(dir, { recursive: true });
    const temporary = `${indexFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, dars }, null, 2)}\n`);
    await rename(temporary, indexFile);
  }

  return {
    dir,
    async put(bytes) {
      const sha256 = sha256Of(bytes);
      const file = join(dir, `${sha256}.dar`);
      const existing = await stat(file).catch(() => null);
      if (existing === null || existing.size !== bytes.length) {
        await mkdir(dir, { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        await writeFile(temporary, bytes);
        await rename(temporary, file);
      }
      return { sha256, file };
    },
    list: () => readIndex(),
    async get(sha256) {
      return (await readIndex()).find((dar) => dar.sha256 === sha256) ?? null;
    },
    save(record) {
      const next = queue.then(async () => {
        const dars = (await readIndex()).filter((dar) => dar.sha256 !== record.sha256);
        dars.push(record);
        dars.sort((a, b) => a.fileName.localeCompare(b.fileName) || a.sha256.localeCompare(b.sha256));
        await writeIndex(dars);
      });
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

// A store in memory, for tests and for callers with nowhere to write.
export function createMemoryDarStore(dir = "/memory/dars"): DarStore & { bytes: Map<string, Uint8Array> } {
  const bytes = new Map<string, Uint8Array>();
  const records = new Map<string, StoredDar>();
  return {
    dir,
    bytes,
    async put(content) {
      const sha256 = sha256Of(content);
      bytes.set(sha256, content);
      return { sha256, file: join(dir, `${sha256}.dar`) };
    },
    async list() {
      return [...records.values()];
    },
    async get(sha256) {
      return records.get(sha256) ?? null;
    },
    async save(record) {
      records.set(record.sha256, structuredClone(record));
    },
  };
}
