import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { ALLOWLIST, manifest, tree } from "./fixture-tree.ts";

const MAIN = join(import.meta.dirname, "main.ts");

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("exits 0 and says so when every check passes", async (t) => {
  const root = await tree(t, { "dependency-allowlist.json": ALLOWLIST, "package.json": manifest({ name: "repo" }), "features/a/web/index.ts": "export {};\n" });
  const result = run("--root", root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "allowlist: 1 package.json file, no violations\nboundaries: 1 source file, no violations\n");
});

test("prints each violation as file:line and exits 1", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo", dependencies: { "left-pad": "1.3.0" } }),
    "features/a/web/index.ts": '\nimport { x } from "../server/index.ts";\n',
  });
  const result = run("--root", root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^package\.json:4: \[dependency-allowlist\] "left-pad" in dependencies is not in dependency-allowlist\.json$/m);
  assert.match(result.stderr, /^features\/a\/web\/index\.ts:2: \[feature-entry-points\] web\/ imports server\//m);
  assert.match(result.stderr, /^Rules broken:$/m);
  assert.match(result.stdout, /allowlist: 1 package\.json file, 1 violation/);
});

test("runs only the checks named", async (t) => {
  const root = await tree(t, { "dependency-allowlist.json": ALLOWLIST, "package.json": manifest({ name: "repo", dependencies: { "left-pad": "1.3.0" } }) });
  const result = run("--root", root, "boundaries");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /allowlist/);
});

test("fails when a check cannot run, and on an unknown check", async (t) => {
  const root = await tree(t, { "package.json": manifest({ name: "repo" }) });
  const missing = run("--root", root, "allowlist");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^allowlist: could not run: .*dependency-allowlist\.json/m);
  const unknown = run("--root", root, "nope");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown check "nope"/);
});
