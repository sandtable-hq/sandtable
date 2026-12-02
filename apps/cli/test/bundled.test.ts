// `sandtable open hello` and `sandtable new <folder>`: the examples that ship with Sandtable, from
// this repository's examples/ as a checkout runs them (packages/install). open runs against the
// in-process daemon on the services' fakes, as far as the review. No Docker.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readMarker, readRecent } from "@sandtable/home";
import { BUNDLED_EXAMPLES, TEMPLATE_EXAMPLE, install } from "@sandtable/install";
import { EXIT, runCli, type CliIo } from "../src/index.ts";
import { nameNetwork } from "../src/new.ts";
import { harness, type Harness } from "../../../packages/services/test/fakes.ts";
import { cliCommands as appsCommands, exampleChecks as appsChecks } from "../../../features/apps/shared/index.ts";
import { open } from "./opening.ts";

const BUNDLED = { dir: install.examples, names: BUNDLED_EXAMPLES, template: TEMPLATE_EXAMPLE };
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function fakes(): Promise<Harness> {
  const h = await harness();
  cleanups.push(() => h.cleanup());
  return h;
}

// Runs a command that needs no daemon. `bundled` null: a CLI without the examples that ship with Sandtable.
async function local(argv: string[], cwd: string, bundled: CliIo["bundled"] | null = BUNDLED): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    cwd,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("no daemon")),
    features: [{ feature: "apps", commands: appsCommands, exampleChecks: appsChecks }],
    sleep: async () => undefined,
    ...(bundled === null || bundled === undefined ? {} : { bundled }),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("open hello copies the hello example into the home, opens the copy as far as the review, and uses it again next time", { timeout: 120_000 }, async () => {
  const h = await fakes();
  const home = await tempDir("st-home-");
  const cwd = await tempDir("st-cwd-");
  const copy = join(home, "examples", "hello");
  const opened = await open(h, ["open", "hello"], { home, cwd, ask: "n", bundled: BUNDLED });
  assert.equal(opened.code, EXIT.waiting, `${opened.out}\n${opened.err}`);
  assert.match(opened.out, new RegExp(`^Copying the hello example that ships with Sandtable into ${copy}$`, "m"));
  assert.match(opened.out, new RegExp(`Starting Sandtable for network hello in ${copy} \\.\\.\\.`));
  assert.match(opened.out, /Example: network hello/);
  assert.match(opened.out, /Apps\n {2}hello \(Hello, Canton\) {2}UI ui: 6 files/);
  assert.equal(await readFile(join(copy, "sandtable.json"), "utf8"), await readFile(join(install.examples, "hello", "sandtable.json"), "utf8"));
  assert.equal((await readMarker(copy))?.kind, "bundled");
  assert.deepEqual(
    (await readRecent(home)).map((example) => [example.folder, example.source, example.network]),
    [[copy, "hello", "hello"]],
  );

  await writeFile(join(copy, "GUIDE.md"), "# My hello\n");
  const again = await open(h, ["open", "hello"], { home, cwd, ask: "n", bundled: BUNDLED });
  assert.equal(again.code, EXIT.waiting, `${again.out}\n${again.err}`);
  assert.match(again.out, new RegExp(`^Using your copy of the hello example in ${copy}, as it is\\.$`, "m"));
  assert.equal(await readFile(join(copy, "GUIDE.md"), "utf8"), "# My hello\n");

  const update = await open(h, ["open", "hello", "--update"], { home, cwd, bundled: BUNDLED });
  assert.equal(update.code, EXIT.usage);
  assert.match(update.err, /--update is for a git URL or a spec URL/);
});

test("open hello next to a folder named hello opens that folder, and without a home it is a folder only", async () => {
  const h = await fakes();
  const home = await tempDir("st-home-");
  const cwd = await tempDir("st-cwd-");
  const none = await open(h, ["open", "hello"], { cwd, bundled: BUNDLED });
  assert.equal(none.code, EXIT.failed);
  assert.match(none.err, new RegExp(`${join(cwd, "hello")} does not exist`));
  assert.equal(none.started, 0);

  await mkdir(join(cwd, "hello"));
  await writeFile(join(cwd, "hello", "sandtable.json"), "{}");
  const here = await open(h, ["open", "hello"], { home, cwd, bundled: BUNDLED });
  assert.equal(here.code, EXIT.failed);
  assert.match(here.err, new RegExp(`${join(cwd, "hello", "sandtable.json")} cannot be opened`));
  assert.doesNotMatch(here.out, /Copying/);
});

test("new makes a folder from the template, names the network after it, and check finds it ready", async () => {
  const cwd = await tempDir("st-new-");
  const made = await local(["new", "demo-two"], cwd);
  assert.equal(made.code, EXIT.ok, made.err);
  const folder = join(cwd, "demo-two");
  assert.match(made.out, new RegExp(`^Made ${folder} from the example template that ships with Sandtable: \\d+ files\\.$`, "m"));
  assert.match(made.out, /The network is named demo-two, after the folder\./);
  assert.match(made.out, /sandtable check demo-two {4}checks it/);
  assert.match(made.out, /sandtable open demo-two {5}shows what it brings/);
  // The spec is the template's, with only its name changed, and laid out as it was.
  const template = await readFile(join(install.examples, TEMPLATE_EXAMPLE, "sandtable.json"), "utf8");
  const spec = await readFile(join(folder, "sandtable.json"), "utf8");
  assert.deepEqual(JSON.parse(spec), { ...(JSON.parse(template) as object), name: "demo-two" });
  assert.equal(spec.split("\n").length, template.split("\n").length);
  for (const file of ["README.md", "GUIDE.md", "ui/index.html", "ui/sandtable.js", "daml/daml.yaml", "daml/src/Main.daml", "daml/my-example-0.1.0.dar"])
    assert.deepEqual(await readFile(join(folder, file)), await readFile(join(install.examples, TEMPLATE_EXAMPLE, file)), file);

  const checked = await local(["check", "demo-two"], cwd);
  assert.equal(checked.code, EXIT.ok, checked.err);
  assert.match(checked.out, /is ready to open: 3 units, 1 DAR, 1 app, guide GUIDE\.md/);
});

test("new keeps the template's network name when the folder's is not one, and refuses a folder that holds something", async () => {
  const cwd = await tempDir("st-new-");
  const made = await local(["new", "My_Example"], cwd);
  assert.equal(made.code, EXIT.ok, made.err);
  assert.match(made.out, /The network is named my-example, as in the template, because a network name is 1 to 16 lowercase letters/);
  assert.equal((JSON.parse(await readFile(join(cwd, "My_Example", "sandtable.json"), "utf8")) as { name: string }).name, "my-example");

  const again = await local(["new", "My_Example"], cwd);
  assert.equal(again.code, EXIT.failed);
  assert.match(again.err, /already holds something\. Choose a new folder, or an empty one/);

  await mkdir(join(cwd, "empty"));
  assert.equal((await local(["new", "empty"], cwd)).code, EXIT.ok);

  const missing = await local(["new"], cwd);
  assert.equal(missing.code, EXIT.usage);
  assert.match(missing.err, /"new" needs a folder: sandtable new <folder>/);
  const noTemplate = await local(["new", "x"], cwd, null);
  assert.equal(noTemplate.code, EXIT.failed);
  assert.match(noTemplate.err, /no example template/);
});

test("naming the network changes the spec's name only, and leaves a spec it does not recognise as it is", async () => {
  const dir = await tempDir("st-name-");
  await writeFile(join(dir, "sandtable.json"), '{\n  "apiVersion": "sandtable/v1",\n  "name": "my-example",\n  "apps": [{ "id": "a" }]\n}\n');
  assert.deepEqual(await nameNetwork(dir, "other"), { name: "other", renamed: true });
  assert.equal(await readFile(join(dir, "sandtable.json"), "utf8"), '{\n  "apiVersion": "sandtable/v1",\n  "name": "other",\n  "apps": [{ "id": "a" }]\n}\n');
  assert.deepEqual(await nameNetwork(dir, "other"), { name: "other", renamed: false });
  // The first "name" in this file is not the spec's own: it is left alone.
  const odd = '{\n  "units": [{ "name": "x" }],\n  "name": "my-example"\n}\n';
  await writeFile(join(dir, "sandtable.json"), odd);
  assert.deepEqual(await nameNetwork(dir, "other"), { name: "my-example", renamed: false });
  assert.equal(await readFile(join(dir, "sandtable.json"), "utf8"), odd);
});
