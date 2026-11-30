import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAllowlist, parseAllowlist } from "./allowlist.ts";
import { ALLOWLIST, manifest, tree } from "./fixture-tree.ts";

test("clean manifests pass, including workspace packages that depend on each other", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo", workspaces: ["packages/*"], devDependencies: { typescript: "~6.0.3", eslint: "10.15.0" } }),
    "packages/a/package.json": manifest({ name: "@repo/a", dependencies: { react: "19.2.0", zod: "^4.1.0", "@repo/b": "*" } }),
    "packages/b/package.json": manifest({ name: "@repo/b", peerDependencies: { "@grpc/grpc-js": "^1.14.0" } }),
  });
  const result = await checkAllowlist(root);
  assert.deepEqual(result.violations, []);
  assert.equal(result.summary, "3 package.json files");
});

test("a package missing from the allowlist is reported with file and line", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo" }),
    "apps/x/package.json": manifest({ name: "x", dependencies: { react: "19.2.0", "left-pad": "1.3.0" } }),
  });
  const { violations } = await checkAllowlist(root);
  assert.deepEqual(violations, [
    { file: "apps/x/package.json", line: 5, rule: "dependency-allowlist", message: '"left-pad" in dependencies is not in dependency-allowlist.json' },
  ]);
});

test("a development package in dependencies and a runtime package in devDependencies are both reported", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo", dependencies: { typescript: "6.0.3" }, devDependencies: { react: "19.2.0" } }),
  });
  const messages = (await checkAllowlist(root)).violations.map((violation) => `${violation.line}: ${violation.message}`);
  assert.deepEqual(messages, [
    '4: "typescript" is a development package in dependency-allowlist.json and belongs in devDependencies, not dependencies',
    '7: "react" is a runtime package in dependency-allowlist.json and belongs in dependencies, not devDependencies',
  ]);
});

test("peer and optional dependencies take runtime packages only", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo", peerDependencies: { eslint: "10.15.0" }, optionalDependencies: { typescript: "6.0.3" } }),
  });
  const { violations } = await checkAllowlist(root);
  assert.equal(violations.length, 2);
  assert.match(violations[0]!.message, /"eslint" .* not peerDependencies/);
  assert.match(violations[1]!.message, /"typescript" .* not optionalDependencies/);
});

test("an alias, git URL, or path that installs something else under an allowlisted name is reported", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo", dependencies: { react: "npm:preact@10.0.0", zod: "github:someone/zod", "@grpc/grpc-js": "file:../grpc" } }),
  });
  const { violations } = await checkAllowlist(root);
  assert.equal(violations.length, 3);
  for (const violation of violations) assert.match(violation.message, /must use a version range from the registry/);
});

test("node_modules, dot-directories, and directories the root .gitignore names are not scanned", async (t) => {
  const bad = manifest({ name: "bad", dependencies: { "left-pad": "1.3.0" } });
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    ".gitignore": "node_modules/\ndist/\n*.log\n",
    "package.json": manifest({ name: "repo" }),
    "node_modules/left-pad/package.json": bad,
    "packages/a/node_modules/x/package.json": bad,
    ".claude/worktrees/w/package.json": bad,
    "apps/desktop/dist/package.json": bad,
  });
  assert.deepEqual((await checkAllowlist(root)).violations, []);
});

test("an unreadable package.json fails the check instead of being skipped", async (t) => {
  const root = await tree(t, {
    "dependency-allowlist.json": ALLOWLIST,
    "package.json": manifest({ name: "repo" }),
    "packages/a/package.json": "{ not json",
  });
  const { violations } = await checkAllowlist(root);
  assert.equal(violations.length, 1);
  assert.equal(violations[0]!.file, "packages/a/package.json");
  assert.match(violations[0]!.message, /cannot parse/);
});

test("a malformed allowlist throws rather than allowing everything", () => {
  assert.throws(() => parseAllowlist("{}"), /no "runtime" array/);
  assert.throws(() => parseAllowlist('{ "runtime": [{ "use": "x" }], "development": [] }'), /"runtime"\[0\] has no "name"/);
});
