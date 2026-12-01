import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { BUNDLED_EXAMPLES, TEMPLATE_EXAMPLE, daemonCommand, featureEntry, install, installAt, versionOf } from "../src/index.ts";

const REPO = resolve(import.meta.dirname, "..", "..", "..");

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

test("in a checkout, the TypeScript sources: every path is in the repository, and every entry is a .ts file there", async () => {
  assert.equal(install.kind, "checkout");
  assert.equal(install.root, REPO);
  assert.equal(install.moduleExtension, ".ts");
  assert.equal(install.features, join(REPO, "features"));
  assert.equal(install.webDist, join(REPO, "apps", "web", "dist"));
  assert.equal(install.stacks, join(REPO, "stacks"));
  assert.equal(install.presets, join(REPO, "presets"));
  assert.equal(install.examples, join(REPO, "examples"));
  for (const entry of [install.cliMain, install.daemonMain, install.mcpMain]) assert.ok(await isFile(entry), entry);
  assert.equal(install.daemonMain, join(REPO, "apps", "daemon", "src", "main.ts"));
  assert.equal(install.mcpMain, join(REPO, "apps", "mcp", "src", "main.ts"));
  assert.ok(await isFile(featureEntry(install, "apps", "server")));
  assert.ok(await isFile(featureEntry(install, "apps", "shared")));
  assert.ok(await isFile(join(install.stacks, "splice-0.10.3.json")));
  assert.ok(await isFile(join(install.presets, "minimal.json")));
  for (const name of [TEMPLATE_EXAMPLE, ...BUNDLED_EXAMPLES]) assert.ok(await isFile(join(install.examples, name, "sandtable.json")), name);
});

test("in the installed package, the same tree compiled to JavaScript: the module's own .js file says so", () => {
  const root = join("/", "home", "me", "node_modules", "sandtable");
  const installed = installAt(join(root, "packages", "install", "src", "index.js"));
  assert.equal(installed.kind, "package");
  assert.equal(installed.root, root);
  assert.equal(installed.moduleExtension, ".js");
  assert.equal(installed.daemonMain, join(root, "apps", "daemon", "src", "main.js"));
  assert.equal(installed.mcpMain, join(root, "apps", "mcp", "src", "main.js"));
  assert.equal(installed.cliMain, join(root, "apps", "cli", "src", "main.js"));
  assert.equal(installed.webDist, join(root, "apps", "web", "dist"));
  assert.equal(installed.stacks, join(root, "stacks"));
  assert.equal(installed.examples, join(root, "examples"));
  assert.equal(featureEntry(installed, "ledger", "server"), join(root, "features", "ledger", "server", "index.js"));
  assert.equal(featureEntry(installed, "ledger", "shared"), join(root, "features", "ledger", "shared", "index.js"));
});

test("a module that is neither the source nor its compiled file is refused", () => {
  assert.throws(() => installAt("/x/packages/install/src/index.mjs"), /neither a TypeScript source nor its compiled JavaScript/);
});

test("the version is the root package.json's, and one without a version is refused", async () => {
  const repository = JSON.parse(await readFile(join(REPO, "package.json"), "utf8")) as { version: string };
  assert.equal(await versionOf(install), repository.version);
  const dir = await mkdtemp(join(tmpdir(), "st-install-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "sandtable", version: "1.2.3" }));
    assert.equal(await versionOf({ root: dir }), "1.2.3");
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "sandtable" }));
    await assert.rejects(versionOf({ root: dir }), /has no version/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the command that starts the daemon names it by its full path, quoted for the shell when it must be", () => {
  assert.equal(daemonCommand("/home/me/net"), `node ${join(REPO, "apps", "daemon", "src", "main.ts")} --root /home/me/net`);
  const installed = installAt("/Users/me/My Tools/node_modules/sandtable/packages/install/src/index.js");
  assert.equal(
    daemonCommand("/Users/me/it's here", installed),
    "node '/Users/me/My Tools/node_modules/sandtable/apps/daemon/src/main.js' --root '/Users/me/it'\\''s here'",
  );
});
