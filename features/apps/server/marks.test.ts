import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MARKS_FILE, MarksStore } from "./marks.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-marks-"));
  dirs.push(dir);
  return join(dir, ".sandtable", "demo");
}

test("no file means no marks, and nothing is written until a step starts", async () => {
  const dir = await stateDir();
  const store = new MarksStore(dir);
  assert.equal(store.problem, "the guide's marks have not been read yet");
  await store.load();
  assert.equal(store.problem, null);
  assert.deepEqual(store.marks, { guideVersion: 1, current: null, marks: {} });
  await assert.rejects(stat(join(dir, MARKS_FILE)));
});

test("starting a step writes its mark owner-only, whole, and survives a restart; starting again moves it", async () => {
  const dir = await stateDir();
  const store = new MarksStore(dir);
  await store.load();
  await store.start("one", { at: "2026-12-01T10:00:00.000Z", offsets: { "bank-a": 4, "bank-b": 2 } });
  await store.start("two", { at: "2026-12-01T10:05:00.000Z", offsets: { "bank-a": 7 } });
  const info = await stat(join(dir, MARKS_FILE));
  assert.equal(info.mode & 0o777, 0o600);
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name.endsWith(".tmp")),
    [],
    "no temporary file is left",
  );

  const reloaded = new MarksStore(dir);
  await reloaded.load();
  assert.equal(reloaded.marks.current, "two");
  assert.deepEqual(reloaded.marks.marks["one"], { at: "2026-12-01T10:00:00.000Z", offsets: { "bank-a": 4, "bank-b": 2 } });

  await reloaded.start("one", { at: "2026-12-01T10:09:00.000Z", offsets: { "bank-a": 9, "bank-b": 3 } });
  assert.equal(reloaded.marks.current, "one");
  assert.deepEqual(reloaded.marks.marks["one"]?.offsets, { "bank-a": 9, "bank-b": 3 });
  assert.deepEqual(Object.keys(reloaded.marks.marks).sort(), ["one", "two"]);
});

test("starts asked at once are written one after the other, the last one current", async () => {
  const dir = await stateDir();
  const store = new MarksStore(dir);
  await store.load();
  await Promise.all(["a", "b", "c"].map((step, index) => store.start(step, { at: "2026-12-01T10:00:00.000Z", offsets: { "bank-a": index } })));
  const reloaded = new MarksStore(dir);
  await reloaded.load();
  assert.equal(reloaded.marks.current, "c");
  assert.deepEqual(Object.keys(reloaded.marks.marks).sort(), ["a", "b", "c"]);
});

test("a file that cannot be read starts nothing and is never overwritten", async () => {
  const dir = await stateDir();
  await mkdir(dir, { recursive: true });
  for (const text of [
    "not json",
    JSON.stringify({ guideVersion: 2, current: null, marks: {} }),
    JSON.stringify({ guideVersion: 1, current: null, marks: { a: { at: "x", offsets: { u: -1 } } } }),
  ]) {
    await writeFile(join(dir, MARKS_FILE), text);
    const store = new MarksStore(dir);
    await store.load();
    assert.match(store.problem ?? "", /guide\.json/);
    assert.deepEqual(store.marks.marks, {}, "an unreadable file reads as no marks, never as someone else's");
    await assert.rejects(store.start("one", { at: "2026-12-01T10:00:00.000Z", offsets: {} }), /guide\.json/);
    assert.equal(await readFile(join(dir, MARKS_FILE), "utf8"), text);
  }
});
