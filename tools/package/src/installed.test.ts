// End to end: the package built and packed from this repository, installed from its tarball into a
// temporary folder with npm, as someone without a checkout gets it, and run from there: `sandtable
// help`, `sandtable check` on a copy of the hello sample it holds, `sandtable docs --print`, and
// `sandtable-mcp` through an MCP initialize, tools/list, and its docs tools over stdio. Node does not strip types inside node_modules, so a .ts
// file loaded from the package would fail; type stripping is also turned off for every process, so
// one loaded from anywhere else would too. No Docker.
//
// It builds the web app and the docs site with Vite and installs the package's dependencies with npm, from npm's cache
// when it has them (--prefer-offline) and from the registry otherwise: a few seconds with a warm cache.
// SANDTABLE_SKIP_PACKAGE_TEST=1 skips it, for a machine without either.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildPackage, type BuildResult } from "./build.ts";
import { PACKAGE_NAME } from "./manifest.ts";

const SKIP_ENV = "SANDTABLE_SKIP_PACKAGE_TEST";
const skip = process.env[SKIP_ENV] === "1" ? `${SKIP_ENV}=1` : false;

const run = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..", "..", "..");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
let temp = "";
let project = "";
let built: BuildResult;

// What every command runs with: this Node first on the PATH, for the commands' #!/usr/bin/env node,
// a home of its own, and type stripping off.
function environment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
    SANDTABLE_HOME: join(temp, "home"),
    NODE_OPTIONS: "--no-experimental-strip-types",
  };
}

before(
  async () => {
    if (skip !== false) return;
    temp = await mkdtemp(join(tmpdir(), "st-installed-"));
    built = await buildPackage({ root: REPO, out: join(temp, "out") });
    assert.ok(built.tarball !== null);
    project = join(temp, "project");
    await mkdir(project);
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "someone-else", private: true }));
    await run(NPM, ["install", "--prefer-offline", "--no-audit", "--no-fund", built.tarball.path], {
      cwd: project,
      env: { ...process.env, PATH: environment()["PATH"] },
      shell: process.platform === "win32",
    });
  },
  { timeout: 600_000 },
);

after(async () => {
  if (temp !== "") await rm(temp, { recursive: true, force: true });
});

async function command(name: string, args: string[], cwd = project): Promise<{ code: number; out: string; err: string }> {
  const bin = join(project, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
  try {
    const { stdout, stderr } = await run(bin, args, { cwd, env: environment(), shell: process.platform === "win32" });
    return { code: 0, out: stdout, err: stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof failed.code === "number" ? failed.code : 1, out: failed.stdout ?? "", err: failed.stderr ?? "" };
  }
}

test("npm installs the package with its commands, and only its runtime dependencies", { skip }, async () => {
  const installed = JSON.parse(await readFile(join(project, "node_modules", PACKAGE_NAME, "package.json"), "utf8")) as { version: string };
  assert.equal(installed.version, built.version);
  for (const name of ["zod", "@grpc/grpc-js", "@grpc/proto-loader"]) assert.ok(await readFile(join(project, "node_modules", name, "package.json")), name);
  const help = await command("sandtable", ["help"]);
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /^Usage: sandtable <command>/);
  assert.match(help.out, /start \[folder\] +Start Sandtable for a project folder/);
  assert.match(help.out, /Commands from the wallet feature/);
  // npx finds it the same way.
  const npx = await run(NPM, ["exec", "--no", "--", "sandtable", "help"], { cwd: project, env: environment(), shell: process.platform === "win32" });
  assert.match(npx.stdout, /start \[folder\]/);
});

test("the installed package carries its license, its notice, and the licenses of the code Vite bundled", { skip }, async () => {
  const root = join(project, "node_modules", PACKAGE_NAME);
  for (const file of ["LICENSE", "NOTICE"]) assert.ok((await readFile(join(root, file), "utf8")).length > 0, file);
  for (const app of ["web", "docs"]) {
    const licenses = await readFile(join(root, "apps", app, "dist", "THIRD-PARTY-LICENSES.md"), "utf8");
    assert.match(licenses, /react-dom/, app);
    assert.match(licenses, /MIT/, app);
  }
});

test("the installed sandtable checks a copy of the hello sample it holds", { skip }, async () => {
  await cp(join(project, "node_modules", PACKAGE_NAME, "samples", "hello"), join(temp, "hello"), { recursive: true });
  const checked = await command("sandtable", ["check", join(temp, "hello")]);
  assert.equal(checked.code, 0, checked.err);
  assert.match(checked.out, /is ready to start: 1 app \(hello\), an SV and 2 validators, 3 parties, 3 users, 1 DAR/);
});

test("the installed sandtable prints the address of the docs it holds, which Vite built", { skip }, async () => {
  const docs = await command("sandtable", ["docs", "--print"]);
  assert.equal(docs.code, 0, docs.err);
  const index = fileURLToPath(docs.out.trim());
  assert.equal(index, join(await realpath(join(project, "node_modules", PACKAGE_NAME)), "apps", "docs", "dist", "index.html"));
  assert.match(await readFile(index, "utf8"), /<script defer src="\.\/assets\//);
});

test("the installed sandtable-mcp answers an MCP initialize, tools/list, and its docs tools over stdio", { skip }, async () => {
  const root = join(temp, "hello");
  const child = spawn(join(project, "node_modules", ".bin", "sandtable-mcp"), ["--root", root], {
    cwd: project,
    env: { ...environment(), SANDTABLE_AGENT_TOKEN: "sta_installed-test-token" },
    stdio: ["pipe", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    // The docs tools read the package's docs/site, with no daemon.
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "docs_read", arguments: { page: "concepts/seed", section: "a-party-on-several-validators" } },
    },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "docs_search", arguments: { query: "alsoOn" } } },
  ];
  for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.end();
  const code = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  assert.equal(code, 0, stderr);
  const answers = new Map(
    stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> })
      .map((answer) => [answer.id, answer.result]),
  );
  assert.deepEqual(answers.get(1)?.["serverInfo"], { name: "sandtable", title: "Sandtable", version: built.version });
  const tools = (answers.get(2)?.["tools"] as { name: string }[] | undefined)?.map((tool) => tool.name) ?? [];
  // The core's tools, and the features' from the package's features/<name>/shared/index.js.
  for (const name of ["network_status", "docs_search", "docs_read", "ledger_tx", "permissions_users", "deploy_dar"])
    assert.ok(tools.includes(name), `${name} in ${tools.join(", ")}`);
  const text = (id: number): string => ((answers.get(id)?.["content"] as { text: string }[] | undefined) ?? [])[0]?.text ?? "";
  assert.match(text(3), /^Page concepts\/seed: Seed, section a-party-on-several-validators\.\n\n## A party on several validators/);
  assert.match(text(4), /page: concepts\/seed, section: a-party-on-several-validators/);
});
