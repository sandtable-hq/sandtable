// `sandtable docs`: the documentation that comes with this Sandtable, opened in the browser or its
// address printed, with no daemon.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { EXIT, runCli, type CliIo } from "../src/index.ts";

let dir = "";
let index = "";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "st-docs-"));
  index = join(dir, "docs", "index.html");
  await mkdir(join(dir, "docs"));
  await writeFile(index, "<!doctype html>");
});

after(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

async function docs(argv: string[], extra: Partial<CliIo> = {}): Promise<{ code: number; out: string[]; err: string[]; opened: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const code = await runCli(["docs", ...argv], {
    cwd: dir,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("docs calls no daemon")),
    features: [],
    sleep: async () => undefined,
    docsIndex: index,
    openUrl: async (url) => {
      opened.push(url);
      return true;
    },
    ...extra,
  });
  return { code, out, err, opened };
}

test("docs opens the index in the browser, or a page by its path, with no daemon", async () => {
  const home = pathToFileURL(index).href;
  const opened = await docs([]);
  assert.equal(opened.code, EXIT.ok);
  assert.deepEqual(opened.opened, [home]);
  assert.deepEqual(opened.out, [`Opened the documentation: ${home}`]);
  assert.deepEqual((await docs(["ui/traffic"])).opened, [`${home}#/ui/traffic`]);
});

test("--print prints the address and opens nothing", async () => {
  const printed = await docs(["start/install", "--print"]);
  assert.equal(printed.code, EXIT.ok);
  assert.deepEqual(printed.opened, []);
  assert.deepEqual(printed.out, [`${pathToFileURL(index).href}#/start/install`]);
});

test("when no browser opens, docs prints the address to open", async () => {
  const failed = await docs([], { openUrl: async () => false });
  assert.equal(failed.code, EXIT.ok);
  assert.deepEqual(failed.out, [`Could not open a browser. Open this address: ${pathToFileURL(index).href}`]);
});

test("a missing build says how to make one, and a page that is not a path is a usage error", async () => {
  const missing = await docs([], { docsIndex: join(dir, "nowhere", "index.html") });
  assert.equal(missing.code, EXIT.failed);
  assert.match(missing.err.join("\n"), /the documentation is not built: .*npm run build -w apps\/docs/);
  assert.deepEqual(missing.opened, []);
  const bad = await docs(["../secrets"]);
  assert.equal(bad.code, EXIT.usage);
  assert.match(bad.err.join("\n"), /a page is a path such as start\/install/);
});
