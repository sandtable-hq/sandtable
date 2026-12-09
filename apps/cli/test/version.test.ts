// `sandtable version` and `sandtable --version`: the version of this Sandtable alone, with no daemon.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { install, versionOf } from "@sandtable/install";
import { EXIT, runCli, type CliIo } from "../src/index.ts";

// The CLI's io, with the version given unless `known` is false.
async function run(argv: string[], extra: Partial<CliIo> = {}, known = true): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    cwd: process.cwd(),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("version calls no daemon")),
    features: [],
    sleep: async () => undefined,
    ...(known ? { version: async () => "9.8.7" } : {}),
    ...extra,
  });
  return { code, out, err };
}

test("version and --version print the version alone, and call no daemon", async () => {
  for (const argv of [["version"], ["--version"]]) assert.deepEqual(await run(argv), { code: EXIT.ok, out: ["9.8.7"], err: [] }, argv.join(" "));
});

test("--version is taken only as the first word, and version takes no arguments", async () => {
  // As a command's argument it is that command's, here an unknown one.
  const later = await run(["status", "--version"]);
  assert.notEqual(later.out[0], "9.8.7");
  const extra = await run(["version", "now"]);
  assert.equal(extra.code, EXIT.usage);
  assert.match(extra.err.join("\n"), /too many arguments for "version": now/);
});

test("a version that cannot be read is said, and without one the CLI says it does not know it", async () => {
  const broken = await run(["version"], { version: () => Promise.reject(new Error("package.json has no version")) });
  assert.deepEqual([broken.code, broken.err], [EXIT.failed, ["the version could not be read: package.json has no version"]]);
  const none = await run(["--version"], {}, false);
  assert.deepEqual([none.code, none.err], [EXIT.failed, ["this CLI does not know its version"]]);
});

test("the CLI's version is the root package.json's, as main.ts gives it", async () => {
  const root = JSON.parse(await readFile(join(install.root, "package.json"), "utf8")) as { version: string };
  assert.equal(await versionOf(install), root.version);
});
