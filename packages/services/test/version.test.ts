// The Sandtable version a network's lock records is the release's: the root package.json's, which
// the npm package also takes.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SANDTABLE_VERSION } from "../src/context.ts";

test("the version recorded in the lock is the root package.json's", async () => {
  const root = join(import.meta.dirname, "..", "..", "..");
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string };
  assert.equal(SANDTABLE_VERSION, manifest.version);
});
