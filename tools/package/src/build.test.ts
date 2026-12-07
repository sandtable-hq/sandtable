// The package built from this repository into a temporary folder, with a stand-in for the web app so
// Vite does not run: what it holds, what it leaves out, that every import in it resolves, and that it
// runs with Node's type stripping turned off, so no .ts file is loaded. The installed package, from
// the packed tarball, is installed.test.ts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { SAMPLES } from "@sandtable/install";
import { buildPackage, type BuildResult } from "./build.ts";
import { DOCS_URL, PACKAGE_BINS, PACKAGE_FOLDERS, PACKAGE_LEGAL_FILES, PACKAGE_NAME, tarballName } from "./manifest.ts";
import { verifyPackage } from "./verify.ts";

const run = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..", "..", "..");
let temp = "";
let built: BuildResult;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), "st-package-"));
  const web = join(temp, "web");
  await mkdir(join(web, "assets"), { recursive: true });
  await writeFile(join(web, "index.html"), '<!doctype html><script type="module" src="/assets/app.js"></script>');
  await writeFile(join(web, "assets", "app.js"), 'console.log("ui");\n//# sourceMappingURL=app.js.map\n');
  await writeFile(join(web, "assets", "app.js.map"), "{}");
  const docs = join(temp, "docs");
  await mkdir(join(docs, "assets"), { recursive: true });
  await writeFile(join(docs, "index.html"), '<!doctype html><script defer src="./assets/site.js"></script>');
  await writeFile(join(docs, "assets", "site.js"), 'console.log("docs");\n//# sourceMappingURL=site.js.map\n');
  await writeFile(join(docs, "assets", "site.js.map"), "{}");
  built = await buildPackage({ root: REPO, out: join(temp, "out"), webDist: web, docsDist: docs });
  // The package's dependencies, as an installation would put them next to it.
  await symlink(join(REPO, "node_modules"), join(temp, "node_modules"), "dir");
});

after(async () => {
  if (temp !== "") await rm(temp, { recursive: true, force: true });
});

async function sourceExists(path: string): Promise<boolean> {
  return readFile(join(REPO, path)).then(
    () => true,
    () => false,
  );
}

test("the package holds the runtime modules as JavaScript, the web app, the docs site, the stacks and the public networks' snapshots, the presets, and hello", async () => {
  const files = new Set(built.files);
  for (const path of [
    ...Object.values(PACKAGE_BINS),
    "package.json",
    "README.md",
    "apps/daemon/src/main.js",
    "packages/install/src/index.js",
    "apps/web/dist/index.html",
    "apps/web/dist/assets/app.js",
    "apps/docs/dist/index.html",
    "apps/docs/dist/assets/site.js",
    "docs/site/nav.json",
    "docs/site/concepts/spec.md",
    "docs/site/reference/spec-fields.md",
    "stacks/splice-0.10.3.json",
    // MainNet's prices, which the Traffic screen prices bytes with (0.1.0 to 0.1.2 shipped without it).
    "stacks/networks/mainnet.json",
    "presets/minimal.json",
    "presets/ten-validators.json",
    ...SAMPLES.flatMap((name) => [`samples/${name}/sandtable.json`, `samples/${name}/README.md`]),
  ])
    assert.ok(files.has(path), path);
  // Every feature's server/ and shared/ entry, which the daemon, the CLI, and the MCP server discover.
  for (const feature of ["agents", "connect", "deploy", "ledger", "network", "permissions", "topology", "wallet"])
    for (const area of ["server", "shared"])
      assert.equal(files.has(`features/${feature}/${area}/index.js`), await sourceExists(`features/${feature}/${area}/index.ts`), `${feature}/${area}`);
  assert.equal((await readFile(join(built.dir, "apps/web/dist/assets/app.js"), "utf8")).includes("sourceMappingURL"), false);
  assert.equal((await readFile(join(built.dir, "apps/docs/dist/assets/site.js"), "utf8")).includes("sourceMappingURL"), false);
  assert.equal(files.has("apps/docs/dist/assets/site.js.map"), false);
});

test("the package leaves out TypeScript, tests, the testkit, fixtures, the apps' sources, the repository's own docs, and tools", () => {
  const unwanted = [
    /\.(?:[cm]?ts|tsx|map)$/,
    /(?:^|\/)(?:test|tests|testing)\//,
    /\.(?:test|spec|qual)\.js$/,
    /^packages\/testkit\//,
    /^features\/[^/]+\/web\//,
    /^apps\/(?:web\/(?!dist\/)|docs\/(?!dist\/)|desktop\/)/,
    /^docs\/(?!site\/)/,
    /^(?:e2e|fixtures|tools)\//,
    /(?:^|\/)\.[^/]+/,
  ];
  // A sample is shipped whole, its Daml tests included: they are the sample's, not Sandtable's.
  for (const path of built.files.filter((file) => !file.startsWith("samples/"))) for (const pattern of unwanted) assert.doesNotMatch(path, pattern);
  assert.ok(built.files.includes("samples/hello/daml/test/HelloTest.daml"));
  for (const path of built.files.filter((file) => file.startsWith("samples/"))) assert.doesNotMatch(path, /(?:^|\/)\.[^/]+/);
  const tops = new Set(built.files.map((path) => path.split("/")[0]));
  assert.deepEqual([...tops].sort(), ["README.md", ...PACKAGE_FOLDERS, ...PACKAGE_LEGAL_FILES, "package.json"].sort());
});

test("it carries the repository's license and notice, as the repository has them", async () => {
  for (const file of PACKAGE_LEGAL_FILES) assert.equal(await readFile(join(built.dir, file), "utf8"), await readFile(join(REPO, file), "utf8"), file);
});

test("its package.json: the name, the repository's version and engines, two commands, and only the runtime packages the code imports", async () => {
  const manifest = JSON.parse(await readFile(join(built.dir, "package.json"), "utf8")) as Record<string, unknown>;
  const repository = JSON.parse(await readFile(join(REPO, "package.json"), "utf8")) as { version: string; engines: unknown };
  assert.equal(manifest["name"], PACKAGE_NAME);
  assert.equal(manifest["version"], repository.version);
  assert.deepEqual(manifest["engines"], repository.engines);
  assert.equal(manifest["type"], "module");
  assert.deepEqual(manifest["bin"], { sandtable: "apps/cli/src/main.js", "sandtable-mcp": "apps/mcp/src/main.js" });
  assert.deepEqual(Object.keys(manifest["dependencies"] as object), ["@grpc/grpc-js", "@grpc/proto-loader", "zod"]);
  const allowlist = JSON.parse(await readFile(join(REPO, "dependency-allowlist.json"), "utf8")) as { runtime: { name: string }[] };
  for (const name of Object.keys(manifest["dependencies"] as object))
    assert.ok(
      allowlist.runtime.some((entry) => entry.name === name),
      name,
    );
  for (const absent of ["devDependencies", "scripts", "workspaces", "private"]) assert.equal(manifest[absent], undefined, absent);
  // Scoped, so it is public only by saying so.
  assert.ok(PACKAGE_NAME.startsWith("@"));
  assert.deepEqual(manifest["publishConfig"], { access: "public" });
  assert.equal(manifest["license"], "Apache-2.0");
  assert.equal(manifest["homepage"], DOCS_URL);
  assert.deepEqual(manifest["repository"], { type: "git", url: "git+https://github.com/sandtable-hq/sandtable.git" });
  assert.deepEqual(manifest["files"], [...PACKAGE_FOLDERS, ...PACKAGE_LEGAL_FILES]);
});

test("the tarball is named as npm pack names it, and the README uses only commands the CLI has", async () => {
  assert.equal(tarballName("@sandtable-hq/sandtable", "0.1.0"), "sandtable-hq-sandtable-0.1.0.tgz");
  assert.equal(tarballName("sandtable", "0.1.0"), "sandtable-0.1.0.tgz");
  const readme = await readFile(join(built.dir, "README.md"), "utf8");
  // Installed from the npm registry, by its scoped name.
  assert.ok(readme.includes(`npm install -g ${PACKAGE_NAME}\n`));
  assert.ok(readme.includes("Apache License 2.0"));
  for (const removed of [" open ", " new "])
    assert.ok(!readme.includes(`sandtable${removed}`) && !readme.includes(`${PACKAGE_NAME}${removed}`), removed.trim());
  for (const command of ["help", "docs", "check", "start", "down"]) assert.ok(readme.includes(`sandtable ${command}`), command);
});

test("the tarball holds what the folder holds, and every import inside it resolves", async () => {
  assert.ok(built.tarball !== null);
  assert.equal(built.tarball.path, join(temp, "out", tarballName(PACKAGE_NAME, built.version)));
  assert.deepEqual(built.tarball.files, built.files);
  const verified = await verifyPackage(built.dir, new Set(Object.keys(built.dependencies)));
  assert.deepEqual(verified.problems, []);
  // The only imports whose name is computed are the two places that discover features by folder.
  assert.deepEqual([...new Set(built.graph.computedImports.map((item) => item.module))].sort(), ["apps/cli/src/commands.ts", "apps/daemon/src/modules.ts"]);
});

test("a package with TypeScript, test code, or an import that does not resolve is not right", async () => {
  const dir = join(temp, "broken");
  await mkdir(join(dir, "apps", "cli", "src"), { recursive: true });
  await mkdir(join(dir, "packages", "x", "test"), { recursive: true });
  await writeFile(join(dir, "package.json"), "{}");
  await writeFile(join(dir, "apps", "cli", "src", "main.js"), 'import "./gone.js";\nimport "left-pad";\nimport "zod";\nimport "node:fs";\n');
  await writeFile(join(dir, "apps", "cli", "src", "run.ts"), "export {};\n");
  await writeFile(join(dir, "packages", "x", "test", "x.js"), "");
  await writeFile(join(dir, "stray.txt"), "");
  const { problems } = await verifyPackage(dir, new Set(["zod"]));
  const said = problems.join("\n");
  assert.match(said, /apps\/cli\/src\/main\.js does not start with #!\/usr\/bin\/env node/);
  assert.match(said, /apps\/cli\/src\/main\.js:1 imports \.\/gone\.js, which the package does not hold/);
  assert.match(said, /apps\/cli\/src\/main\.js:2 imports left-pad, which is neither a Node built-in nor a dependency/);
  assert.doesNotMatch(said, /imports (?:zod|node:fs)/);
  assert.match(said, /apps\/cli\/src\/run\.ts is TypeScript/);
  assert.match(said, /packages\/x\/test\/x\.js is test code/);
  assert.match(said, /stray\.txt is outside the package's folders/);
  assert.match(said, /the sandtable-mcp command's entry apps\/mcp\/src\/main\.js is missing/);
  assert.match(said, /apps\/web\/dist\/index\.html is missing/);
  assert.match(said, /stacks\/ holds no stack manifest/);
});

// Node with its type stripping off: loading any .ts file fails.
async function node(args: string[], cwd: string, env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, ["--no-experimental-strip-types", ...args], { cwd, env: { ...process.env, ...env } });
    return { code: 0, out: stdout, err: stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code ?? 1, out: failed.stdout ?? "", err: failed.stderr ?? "" };
  }
}

test("compiled, it runs with type stripping off: help, and check on a copy of the sample it holds", async () => {
  const cli = join(built.dir, "apps", "cli", "src", "main.js");
  const cwd = await mkdtemp(join(temp, "cwd-"));
  const env = { SANDTABLE_HOME: join(temp, "home") };
  const help = await node([cli, "help"], cwd, env);
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /start \[folder\] +Start Sandtable for a project folder/);
  assert.match(help.out, /Commands from the ledger feature/);
  await cp(join(built.dir, "samples", "hello"), join(cwd, "hello"), { recursive: true });
  const checked = await node([cli, "check", "hello"], cwd, env);
  assert.equal(checked.code, 0, checked.err);
  assert.match(checked.out, /is ready to start: 1 app \(hello\), an SV and 2 validators/);
  const docs = await node([cli, "docs", "start/install", "--print"], cwd, env);
  assert.equal(docs.code, 0, docs.err);
  assert.equal(docs.out.trim(), `${pathToFileURL(join(await realpath(built.dir), "apps", "docs", "dist", "index.html")).href}#/start/install`);
});

test("compiled, it knows it is the package: the daemon start starts and the MCP server the Agents screen hands out are the package's", async () => {
  const script = [
    `const { install, versionOf } = await import(${JSON.stringify(pathToFileURL(join(built.dir, "packages/install/src/index.js")).href)});`,
    `const { findMcpEntry, launchFor } = await import(${JSON.stringify(pathToFileURL(join(built.dir, "features/agents/server/launch.js")).href)});`,
    "const entry = await findMcpEntry();",
    'console.log(JSON.stringify({ install, version: await versionOf(install), entry, launch: launchFor(entry, { root: "/p", network: "n" }, "node") }));',
  ].join("\n");
  const ran = await node(["--input-type=module", "-e", script], temp);
  assert.equal(ran.code, 0, ran.err);
  const said = JSON.parse(ran.out) as { install: Record<string, string>; version: string; entry: string; launch: { args: string[] } };
  // Node names a module by its real path.
  const dir = await realpath(built.dir);
  assert.equal(said.install["kind"], "package");
  assert.equal(said.install["root"], dir);
  assert.equal(said.install["moduleExtension"], ".js");
  assert.equal(said.install["daemonMain"], join(dir, "apps", "daemon", "src", "main.js"));
  assert.equal(said.install["webDist"], join(dir, "apps", "web", "dist"));
  assert.equal(said.install["docsDist"], join(dir, "apps", "docs", "dist"));
  assert.equal(said.version, built.version);
  assert.equal(said.entry, join(dir, "apps", "mcp", "src", "main.js"));
  assert.deepEqual(said.launch.args, ["--disable-warning=ExperimentalWarning", said.entry, "--root", "/p", "--network", "n"]);
});

test("a build refuses to write over a folder it did not make, and over the repository", async () => {
  const out = join(temp, "taken");
  await mkdir(join(out, "package"), { recursive: true });
  await writeFile(join(out, "package", "notes.txt"), "mine");
  await assert.rejects(
    buildPackage({ root: REPO, out, webDist: join(temp, "web"), docsDist: join(temp, "docs"), pack: false }),
    new RegExp(`holds something other than a build of ${PACKAGE_NAME}`),
  );
  assert.equal(await readFile(join(out, "package", "notes.txt"), "utf8"), "mine");
  await assert.rejects(buildPackage({ root: REPO, out: REPO, pack: false }), /holds the repository/);
});
