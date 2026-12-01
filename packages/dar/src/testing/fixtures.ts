// For tests: the committed fixtures of the newest stack that has them. fixtures/<stack>/protos holds
// unmodified copies of the pinned .proto files (checked by packages/runtime/src/protos.test.ts), and
// fixtures/<stack>/dars unmodified DARs from the stack's images (see that folder's README).

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..", "..", "..", "..");

async function newestStackWith(folder: string): Promise<string> {
  const stacks = (await readdir(join(REPO, "stacks"))).filter((name) => name.endsWith(".json") && !name.includes(".qualification.")).sort();
  for (const file of stacks.reverse()) {
    const manifest = JSON.parse(await readFile(join(REPO, "stacks", file), "utf8")) as { id: string };
    const dir = join(REPO, "fixtures", manifest.id, folder);
    const found = await readdir(dir).catch(() => null);
    if (found !== null) return dir;
  }
  throw new Error(`no stack has fixtures in fixtures/<stack>/${folder}`);
}

export function protoFixtureDir(): Promise<string> {
  return newestStackWith("protos");
}

export async function darFixture(fileName: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(await newestStackWith("dars"), fileName)));
}

// The two committed DARs.
export const LIFECYCLE_DAR = "splice-validator-lifecycle-0.1.0.dar";
export const TRANSFER_INSTRUCTION_DAR = "splice-api-token-transfer-instruction-v1-1.0.0.dar";

// Builds zip archives for tests elsewhere, such as the safe unpacking of an app's UI archive.
export { makeZip, type ZipInput } from "./wire.ts";
