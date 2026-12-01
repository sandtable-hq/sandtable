// Examples that ship with Sandtable: a name opens a copy in the home, the shipped folder is never
// written to, and a copy is the person's to change.

import assert from "node:assert/strict";
import { access, chmod, constants, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { HomeError, bundledSourceOf, copyExampleFiles, fetchExample, readMarker, type FetchExampleOptions } from "../src/index.ts";
import { Temp, writeFiles } from "./helpers.ts";

const temp = new Temp();
after(() => temp.cleanup());

const SPEC = JSON.stringify({ apiVersion: "sandtable/v1", name: "hello", stack: "splice-0.10.3", units: [{ id: "global", kind: "sv" }] });

// A folder of bundled examples, read-only as an installed package may be, with a hello example and
// state an author's run left in a checkout.
async function bundled(): Promise<{ dir: string; names: string[] }> {
  const dir = await temp.dir("st-bundled-");
  await writeFiles(join(dir, "hello"), {
    "sandtable.json": SPEC,
    "GUIDE.md": "# Hello\n",
    "ui/index.html": "<!doctype html>",
    ".sandtable/hello/state.json": "{}",
    "daml/.daml/dist/x.dar": "built",
  });
  for (const file of ["sandtable.json", "GUIDE.md", "ui/index.html"]) await chmod(join(dir, "hello", file), 0o444);
  return { dir, names: ["hello"] };
}

async function options(overrides: Partial<FetchExampleOptions> = {}): Promise<FetchExampleOptions & { said: string[] }> {
  const said: string[] = [];
  return { cwd: await temp.dir("st-cwd-"), home: await temp.dir("st-home-"), say: (line) => said.push(line), said, ...overrides };
}

async function writable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function tree(dir: string, prefix = ""): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) names.push(...(await tree(join(dir, entry.name), `${path}/`)));
    else names.push(path);
  }
  return names.sort();
}

test("a bundled name is copied into the home, said first, marked, and found again as it is", async () => {
  const shipped = await bundled();
  const opts = await options({ bundled: shipped });
  const copied = await fetchExample("hello", opts);
  const folder = join(opts.home, "examples", "hello");
  assert.equal(copied.how, "copied");
  assert.equal(copied.folder, folder);
  assert.equal(copied.spec, join(folder, "sandtable.json"));
  assert.deepEqual(copied.source, { kind: "bundled", name: "hello", path: join(shipped.dir, "hello"), text: "hello" });
  assert.deepEqual(opts.said, [`Copying the hello example that ships with Sandtable into ${folder}`]);
  // Its files, without the state and build output of the shipped folder, and the marker.
  assert.deepEqual(await tree(folder), [".sandtable/.gitignore", ".sandtable/source.json", "GUIDE.md", "sandtable.json", "ui/index.html"]);
  assert.equal((await readMarker(folder))?.kind, "bundled");
  assert.equal((await readMarker(folder))?.url, "hello");
  // The copy is the person's to change; the shipped files are as they were.
  assert.ok(await writable(join(folder, "GUIDE.md")));
  assert.ok(!(await writable(join(shipped.dir, "hello", "GUIDE.md"))));
  await writeFile(join(folder, "GUIDE.md"), "# Mine\n");

  const again = await fetchExample("hello", opts);
  assert.equal(again.how, "reused");
  assert.equal(again.folder, folder);
  assert.equal(opts.said.at(-1), `Using your copy of the hello example in ${folder}, as it is.`);
  assert.equal(await readFile(join(folder, "GUIDE.md"), "utf8"), "# Mine\n");
});

test("a folder of that name where the person is wins, and a name that is not bundled is a folder", async () => {
  const shipped = await bundled();
  const opts = await options({ bundled: shipped });
  await writeFiles(join(opts.cwd, "hello"), { "sandtable.json": SPEC });
  const inPlace = await fetchExample("hello", opts);
  assert.equal(inPlace.how, "in-place");
  assert.equal(inPlace.folder, join(opts.cwd, "hello"));
  assert.equal(await bundledSourceOf("hello", opts.cwd, shipped), null);
  assert.equal(await bundledSourceOf("other", opts.cwd, shipped), null);
  await assert.rejects(fetchExample("other", opts), /does not exist/);
  // Without `bundled`, a name is a folder only.
  await assert.rejects(fetchExample("hello", await options()), /does not exist/);
});

test("the home's hello that came from elsewhere is left alone, --into copies where asked, and --update is refused", async () => {
  const shipped = await bundled();
  const opts = await options({ bundled: shipped });
  await writeFiles(join(opts.home, "examples", "hello"), { "sandtable.json": SPEC, "mine.txt": "keep" });
  const copied = await fetchExample("hello", opts);
  assert.equal(copied.folder, join(opts.home, "examples", "hello-2"));
  assert.equal(await readFile(join(opts.home, "examples", "hello", "mine.txt"), "utf8"), "keep");

  const into = join(await temp.dir("st-into-"), "fresh");
  assert.equal((await fetchExample("hello", { ...opts, into })).folder, into);
  await assert.rejects(fetchExample("hello", { ...opts, into: join(opts.home, "examples", "hello") }), /already holds something that did not come from hello/);

  const refused = await fetchExample("hello", { ...opts, update: true }).catch((error: unknown) => error);
  assert.ok(refused instanceof HomeError);
  assert.equal(refused.kind, "usage");
  assert.match(refused.message, /--update is for a git URL or a spec URL\. Your copy of the hello example is yours to change/);
});

test("a bundled example missing from where Sandtable ships it says so", async () => {
  const dir = await temp.dir("st-bundled-");
  await mkdir(join(dir, "hello"));
  await assert.rejects(
    bundledSourceOf("hello", await temp.dir("st-cwd-"), { dir, names: ["hello"] }),
    /The hello example that ships with Sandtable is missing/,
  );
});

test("copying takes a new or empty folder only, and a copy that fails leaves nothing behind", async () => {
  const shipped = await bundled();
  const from = join(shipped.dir, "hello");
  const parent = await temp.dir("st-copy-");
  assert.equal(await copyExampleFiles(from, join(parent, "a")), 3);
  await mkdir(join(parent, "empty"));
  assert.equal(await copyExampleFiles(from, join(parent, "empty")), 3);
  await assert.rejects(copyExampleFiles(from, join(parent, "a")), /already holds something\. Choose a new folder, or an empty one/);
  await writeFile(join(parent, "file"), "x");
  await assert.rejects(copyExampleFiles(from, join(parent, "file")), /already holds something/);

  await assert.rejects(
    copyExampleFiles(from, join(parent, "b"), async () => {
      throw new Error("the marker could not be written");
    }),
    /the marker could not be written/,
  );
  await assert.rejects(copyExampleFiles(join(parent, "missing"), join(parent, "c")), /ENOENT/);
  assert.deepEqual((await readdir(parent)).sort(), ["a", "empty", "file"]);
  assert.ok((await lstat(join(parent, "a", "ui"))).isDirectory());
});
