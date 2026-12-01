// The package built from this repository into a temporary folder, with a stand-in for the web app so
// Vite does not run: what it holds, what it leaves out, that every import in it resolves, and that it
// runs with Node's type stripping turned off, so no .ts file is loaded. The installed package, from
// the packed tarball, is installed.test.ts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BUNDLED_EXAMPLES, TEMPLATE_EXAMPLE } from "@sandtable/install";
import { buildPackage, type BuildResult } from "./build.ts";
import { PACKAGE_BINS, PACKAGE_FOLDERS, PACKAGE_NAME } from "./manifest.ts";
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
  built = await buildPackage({ root: REPO, out: join(temp, "out"), webDist: web });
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

test("the package holds the runtime modules as JavaScript, the web app, the stacks, the presets, the template, and hello", async () => {
  const files = new Set(built.files);
  for (const path of [
    ...Object.values(PACKAGE_BINS),
    "package.json",
    "README.md",
    "apps/daemon/src/main.js",
    "packages/install/src/index.js",
    "apps/web/dist/index.html",
    "apps/web/dist/assets/app.js",
    "stacks/splice-0.10.3.json",
    "presets/minimal.json",
    "presets/ten-validators.json",
    `examples/${TEMPLATE_EXAMPLE}/sandtable.json`,
    `examples/${TEMPLATE_EXAMPLE}/ui/sandtable.js`,
    `examples/${TEMPLATE_EXAMPLE}/daml/my-example-0.1.0.dar`,
    ...BUNDLED_EXAMPLES.flatMap((name) => [`examples/${name}/sandtable.json`, `examples/${name}/GUIDE.md`, `examples/${name}/ui/index.html`]),
  ])
    assert.ok(files.has(path), path);
  // Every feature's server/ and shared/ entry, which the daemon, the CLI, and the MCP server discover.
  for (const feature of ["agents", "apps", "connect", "deploy", "ledger", "network", "permissions", "topology"])
    for (const area of ["server", "shared"])
      assert.equal(files.has(`features/${feature}/${area}/index.js`), await sourceExists(`features/${feature}/${area}/index.ts`), `${feature}/${area}`);
  assert.equal((await readFile(join(built.dir, "apps/web/dist/assets/app.js"), "utf8")).includes("sourceMappingURL"), false);
});

test("the package leaves out TypeScript, tests, the testkit, fixtures, the web app's sources, docs, and tools", () => {
  const unwanted = [
    /\.(?:[cm]?ts|tsx|map)$/,
    /(?:^|\/)(?:test|tests|testing)\//,
    /\.(?:test|spec|qual)\.js$/,
    /^packages\/testkit\//,
    /^features\/[^/]+\/web\//,
    /^apps\/(?:web\/(?!dist\/)|docs\/|desktop\/)/,
    /^examples\/test\//,
    /^(?:docs|e2e|fixtures|tools)\//,
    /(?:^|\/)\.[^/]+/,
  ];
  // An example is shipped whole, its Daml tests included: they are the example's, not Sandtable's.
  for (const path of built.files.filter((file) => !file.startsWith("examples/"))) for (const pattern of unwanted) assert.doesNotMatch(path, pattern);
  assert.ok(built.files.includes("examples/hello/daml/test/HelloTest.daml"));
  for (const path of built.files.filter((file) => file.startsWith("examples/"))) assert.doesNotMatch(path, /(?:^|\/)\.[^/]+/);
  const tops = new Set(built.files.map((path) => path.split("/")[0]));
  assert.deepEqual([...tops].sort(), ["README.md", ...PACKAGE_FOLDERS, "package.json"].sort());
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
});

test("the tarball holds what the folder holds, and every import inside it resolves", async () => {
  assert.ok(built.tarball !== null);
  assert.equal(built.tarball.path, join(temp, "out", `${PACKAGE_NAME}-${built.version}.tgz`));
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

test("compiled, it runs with type stripping off: help, new, and check, with the template from inside the package", async () => {
  const cli = join(built.dir, "apps", "cli", "src", "main.js");
  const cwd = await mkdtemp(join(temp, "cwd-"));
  const env = { SANDTABLE_HOME: join(temp, "home") };
  const help = await node([cli, "help"], cwd, env);
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /new <folder> {4}Start an example of your own/);
  assert.match(help.out, /Commands from the ledger feature/);
  const made = await node([cli, "new", "my-example"], cwd, env);
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /from the example template that ships with Sandtable/);
  const checked = await node([cli, "check", "my-example"], cwd, env);
  assert.equal(checked.code, 0, checked.err);
  assert.match(checked.out, /is ready to open: 3 units, 1 DAR, 1 app/);
});

test("compiled, it knows it is the package: the daemon open starts and the MCP server the Agents screen hands out are the package's", async () => {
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
  assert.equal(said.version, built.version);
  assert.equal(said.entry, join(dir, "apps", "mcp", "src", "main.js"));
  assert.deepEqual(said.launch.args, ["--disable-warning=ExperimentalWarning", said.entry, "--root", "/p", "--network", "n"]);
});

test("a build refuses to write over a folder it did not make, and over the repository", async () => {
  const out = join(temp, "taken");
  await mkdir(join(out, "package"), { recursive: true });
  await writeFile(join(out, "package", "notes.txt"), "mine");
  await assert.rejects(buildPackage({ root: REPO, out, webDist: join(temp, "web"), pack: false }), /holds something other than a build of sandtable/);
  assert.equal(await readFile(join(out, "package", "notes.txt"), "utf8"), "mine");
  await assert.rejects(buildPackage({ root: REPO, out: REPO, pack: false }), /holds the repository/);
});
