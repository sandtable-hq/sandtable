import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { temporaryDir } from "./testing.ts";
import { Debouncer, isSourceChange, watchFolder } from "./watch-files.ts";
import { manualTimers } from "./watch-testing.ts";

const HELLO = { source: "src", nested: ["test"] };

test("sources are daml.yaml and .daml files in the source folder", () => {
  assert.equal(isSourceChange("daml.yaml", HELLO), true);
  assert.equal(isSourceChange("src/Hello.daml", HELLO), true);
  assert.equal(isSourceChange("src/Deep/Module.daml", HELLO), true);
  assert.equal(isSourceChange("./src/Hello.daml", HELLO), true);
  assert.equal(isSourceChange("src\\Hello.daml", HELLO), true);
  // Outside the source folder, or not Daml.
  assert.equal(isSourceChange("Other.daml", HELLO), false);
  assert.equal(isSourceChange("src/notes.md", HELLO), false);
  assert.equal(isSourceChange("src", HELLO), false);
  assert.equal(isSourceChange("", HELLO), false);
  // A source of "." takes every .daml file.
  assert.equal(isSourceChange("Other.daml", { source: ".", nested: [] }), true);
});

test("build output, dpm's state, hidden and editor files, node_modules, and nested projects are ignored", () => {
  assert.equal(isSourceChange("sandtable-hello-0.1.0.dar", HELLO), false);
  assert.equal(isSourceChange("sandtable-hello-0.1.0.dar.1234.tmp", HELLO), false);
  assert.equal(isSourceChange(".daml/dist/sandtable-hello-0.1.0.dar", HELLO), false);
  assert.equal(isSourceChange(".daml/package-database/x.daml", HELLO), false);
  assert.equal(isSourceChange("src/.#Hello.daml", HELLO), false);
  assert.equal(isSourceChange("src/.Hello.daml.swp", HELLO), false);
  assert.equal(isSourceChange("src/Hello.daml~", HELLO), false);
  assert.equal(isSourceChange(".git/index", HELLO), false);
  assert.equal(isSourceChange("src/node_modules/x/A.daml", HELLO), false);
  // hello's test package is a project of its own, even when the source folder is ".".
  assert.equal(isSourceChange("test/HelloTest.daml", { source: ".", nested: ["test"] }), false);
  assert.equal(isSourceChange("test/daml.yaml", { source: ".", nested: ["test"] }), false);
  assert.equal(isSourceChange("tests/A.daml", { source: ".", nested: ["test"] }), true);
});

test("changes within the quiet time become one call with every path; later ones another", () => {
  const timers = manualTimers();
  const fired: string[][] = [];
  const debouncer = new Debouncer(300, (files) => fired.push(files), timers);
  assert.equal(debouncer.add("src/B.daml"), true);
  assert.equal(debouncer.add("src/A.daml"), false);
  assert.equal(debouncer.add("src/B.daml"), false);
  assert.equal(debouncer.waiting, true);
  // Each change restarts the wait: only one timer is pending.
  assert.equal(timers.pending(), 1);
  timers.flush();
  assert.deepEqual(fired, [["src/A.daml", "src/B.daml"]]);
  assert.equal(debouncer.waiting, false);
  assert.equal(debouncer.add("daml.yaml"), true);
  timers.flush();
  assert.deepEqual(fired, [["src/A.daml", "src/B.daml"], ["daml.yaml"]]);
});

test("a cancelled wait never fires", () => {
  const timers = manualTimers();
  const fired: string[][] = [];
  const debouncer = new Debouncer(300, (files) => fired.push(files), timers);
  debouncer.add("src/A.daml");
  debouncer.cancel();
  timers.flush();
  assert.deepEqual(fired, []);
  assert.equal(debouncer.waiting, false);
});

test("the real debounce waits for quiet", async () => {
  const fired: string[][] = [];
  const debouncer = new Debouncer(40, (files) => fired.push(files));
  debouncer.add("a.daml");
  await new Promise((resolve) => setTimeout(resolve, 15));
  debouncer.add("b.daml");
  assert.deepEqual(fired, []);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(fired, [["a.daml", "b.daml"]]);
});

test("the folder watcher reports a changed file in a subfolder, relative to the folder", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await mkdir(join(dir, "src"));
  const seen: string[] = [];
  const watcher = watchFolder(
    dir,
    (path) => {
      if (path !== null) seen.push(path.replace(/\\/g, "/"));
    },
    (error) => assert.fail(error),
  );
  t.after(() => watcher.close());
  // Some platforms deliver the first events late: write until the change is seen.
  for (let attempt = 0; attempt < 50 && !seen.includes("src/Main.daml"); attempt++) {
    await writeFile(join(dir, "src", "Main.daml"), `module Main where\n-- ${attempt}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(seen.includes("src/Main.daml"), `seen: ${JSON.stringify(seen)}`);
});
