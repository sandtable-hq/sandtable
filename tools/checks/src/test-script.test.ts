// `npm test` names the folders the repository's tests live in, rather than every test file under the
// root, so that other checkouts in external/ and agent worktrees in .claude/ stay out of it. A test
// file in any other folder would never run, in CI either, so this fails until the script names it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { listFiles } from "./files.ts";

const ROOT = join(import.meta.dirname, "../../..");

test("npm test runs every test file in the repository", async () => {
  const manifest = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const script = manifest.scripts["test"] ?? "";
  const folders = [...script.matchAll(/"([\w.-]+)\/\*\*\/\*\.test\.ts"/g)].map((match) => match[1]);
  assert.ok(folders.length > 0, `npm test names no folders: ${script}`);
  const tests = (await listFiles(ROOT)).filter((path) => path.endsWith(".test.ts"));
  assert.ok(tests.length > 0);
  assert.deepEqual(
    tests.filter((path) => !folders.includes(path.split("/")[0])),
    [],
    "test files in folders npm test does not name",
  );
});
