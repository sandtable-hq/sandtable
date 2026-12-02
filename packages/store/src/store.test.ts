import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { JournalEntry, Lock, NetworkState } from "@sandtable/model";
import {
  GuardHeldError,
  InvalidFileError,
  JournalWriter,
  StateFile,
  acquireGuard,
  ensureStateRoot,
  lockFile,
  networkPaths,
  parseJournal,
  readDaemonInfo,
  readJournal,
  readSpec,
  removeDaemonInfo,
  writeDaemonInfo,
  writeFileAtomic,
  writeSpec,
} from "./index.ts";

const dirs: string[] = [];
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-store-"));
  dirs.push(dir);
  return dir;
}
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

const spec = {
  apiVersion: "sandtable/v2",
  name: "demo",
  stack: "splice-0.10.3",
  synchronizer: { id: "global" },
  validators: [{ id: "bank-a" }],
};

test("a spec is read with defaults and a revision that ignores formatting", async () => {
  const dir = await scratch();
  const path = join(dir, "sandtable.json");
  await writeFile(path, JSON.stringify(spec));
  const first = await readSpec(path);
  assert.ok(first.ok);
  assert.equal(first.spec.runtime.portBase, 20000);
  assert.deepEqual(first.raw, spec);

  // Defaults written out and keys reordered: the same spec, so the same revision.
  await writeFile(
    path,
    JSON.stringify(
      {
        validators: spec.validators,
        synchronizer: spec.synchronizer,
        runtime: { portBase: 20000, layout: "shared" },
        stack: spec.stack,
        name: "demo",
        apiVersion: "sandtable/v2",
      },
      null,
      4,
    ),
  );
  const second = await readSpec(path);
  assert.ok(second.ok);
  assert.equal(second.revision, first.revision);
});

test("a broken spec reports every problem with its path, and a missing one says so", async () => {
  const dir = await scratch();
  const path = join(dir, "sandtable.json");
  const missing = await readSpec(path);
  assert.ok(!missing.ok);
  assert.match(missing.problems[0]?.message ?? "", /does not exist/);

  await writeFile(path, "{ not json");
  const garbled = await readSpec(path);
  assert.ok(!garbled.ok);
  assert.match(garbled.problems[0]?.message ?? "", /not JSON/);

  await writeFile(path, JSON.stringify({ ...spec, name: "Bad_Name", synchronizer: {} }));
  const invalid = await readSpec(path);
  assert.ok(!invalid.ok);
  const paths = invalid.problems.map((problem) => problem.path);
  assert.ok(paths.includes("name"));
  assert.ok(paths.includes("synchronizer.id"));
});

test("writing a spec keeps it as written, with a final newline", async () => {
  const dir = await scratch();
  const path = join(dir, "sandtable.json");
  await writeSpec(path, spec);
  const text = await readFile(path, "utf8");
  assert.equal(text, `${JSON.stringify(spec, null, 2)}\n`);
  assert.equal(await mode(path), 0o644);
});

test("atomic writes leave no temporary files and set the mode", async () => {
  const dir = await scratch();
  const path = join(dir, "file.json");
  await writeFileAtomic(path, "one", 0o600);
  await writeFileAtomic(path, "two", 0o600);
  assert.equal(await readFile(path, "utf8"), "two");
  assert.equal(await mode(path), 0o600);
  assert.deepEqual(await readdir(dir), ["file.json"]);
});

test("state is validated, owner-only, in an owner-only directory", async () => {
  const dir = await scratch();
  const paths = networkPaths(dir, "demo");
  const file = new StateFile(paths.state);
  assert.equal(await file.read(), null);
  const state: NetworkState = {
    stateVersion: 1,
    instanceId: "net-1",
    createdAt: "2026-11-30T10:00:00.000Z",
    appliedSpecRevision: null,
    units: { global: { instanceId: "u-1", kind: "sv", intent: "running", block: 0, parties: {}, seed: {} } },
    departed: [],
    ready: null,
  };
  await file.write(state);
  assert.deepEqual(await file.read(), state);
  assert.equal(await mode(paths.state), 0o600);
  assert.equal(await mode(paths.dir), 0o700);

  // A state the schema rejects is never written.
  const broken = { ...state, units: { global: { ...state.units["global"], block: -1 } } } as unknown as NetworkState;
  await assert.rejects(file.write(broken), InvalidFileError);
  assert.deepEqual(await file.read(), state);

  await writeFile(paths.state, JSON.stringify({ stateVersion: 2 }));
  await assert.rejects(file.read(), (error: unknown) => error instanceof InvalidFileError && error.problems.length > 0);
});

test("the lock is validated on read and write", async () => {
  const dir = await scratch();
  const file = lockFile(join(dir, "sandtable.lock.json"));
  assert.equal(await file.read(), null);
  const lock: Lock = { lockVersion: 1, sandtable: "0.0.0", stack: { id: "s", manifest: "a".repeat(64) }, images: {}, portBlocks: { global: 0 }, dars: {} };
  await file.write(lock);
  assert.deepEqual(await file.read(), lock);
  await assert.rejects(file.write({ ...lock, stack: { id: "s", manifest: "short" } }), InvalidFileError);
});

const entry = (event: "step-started" | "step-finished", stepId: string): JournalEntry => ({
  at: "2026-11-30T10:00:00.000Z",
  operationId: "op-1",
  event,
  stepId,
});

test("the journal appends one line per entry and reads them back", async () => {
  const dir = await scratch();
  const path = join(networkPaths(dir, "demo").journal);
  const writer = await JournalWriter.open(path);
  await Promise.all([writer.append(entry("step-started", "a")), writer.append(entry("step-finished", "a"))]);
  await writer.close();
  const read = await readJournal(path);
  assert.deepEqual(
    read.entries.map((item) => item.event),
    ["step-started", "step-finished"],
  );
  assert.equal(read.tornTail, false);
  assert.equal(await mode(path), 0o600);
  await assert.rejects(writer.append(entry("step-started", "b")));
});

test("the journal rejects entries its schema does not accept", async () => {
  const dir = await scratch();
  const writer = await JournalWriter.open(join(dir, "journal.jsonl"));
  await assert.rejects(writer.append({ event: "made-up" } as unknown as JournalEntry));
  await writer.close();
});

test("a torn last line is skipped when read and cut off before the next append", async () => {
  const dir = await scratch();
  const path = join(dir, "journal.jsonl");
  await writeFile(path, `${JSON.stringify(entry("step-started", "a"))}\n{"at":"2026-11-30T10:0`);
  const read = await readJournal(path);
  assert.equal(read.entries.length, 1);
  assert.equal(read.tornTail, true);

  const writer = await JournalWriter.open(path);
  await writer.append(entry("step-finished", "a"));
  await writer.close();
  const repaired = await readJournal(path);
  assert.deepEqual(
    repaired.entries.map((item) => item.event),
    ["step-started", "step-finished"],
  );
  assert.equal(repaired.tornTail, false);
  assert.deepEqual(repaired.problems, []);
});

test("a complete last entry without its newline is kept", async () => {
  const dir = await scratch();
  const path = join(dir, "journal.jsonl");
  await writeFile(path, JSON.stringify(entry("step-started", "a")));
  assert.equal((await readJournal(path)).entries.length, 1);
  const writer = await JournalWriter.open(path);
  await writer.append(entry("step-finished", "a"));
  await writer.close();
  assert.equal((await readJournal(path)).entries.length, 2);
});

test("a broken line in the middle is reported and skipped, never guessed at", async () => {
  const read = parseJournal(`${JSON.stringify(entry("step-started", "a"))}\ngarbage\n${JSON.stringify(entry("step-finished", "a"))}\n`);
  assert.equal(read.entries.length, 2);
  assert.equal(read.problems.length, 1);
  assert.equal(read.problems[0]?.line, 2);
});

test("one guard per network directory; a stale guard is replaced", async () => {
  const dir = await scratch();
  const path = networkPaths(dir, "demo").guard;
  const first = await acquireGuard(path);
  assert.equal(await mode(path), 0o600);
  await assert.rejects(acquireGuard(path), GuardHeldError);
  await first.release();

  // A guard left by a process that is gone.
  const dead = await acquireGuard(path, { pid: 999999, isAlive: () => false });
  assert.equal(dead.info.pid, 999999);
  const taken = await acquireGuard(path, { isAlive: (pid) => pid !== 999999 });
  assert.equal(taken.info.pid, process.pid);
  // Releasing the stale one does not remove the new holder's guard.
  await dead.release();
  await assert.rejects(acquireGuard(path), GuardHeldError);
  await taken.release();

  // An unreadable guard was never finished, so it is stale too.
  await writeFile(path, "");
  const again = await acquireGuard(path);
  await again.release();
});

test("the daemon file is owner-only and removed when the daemon stops", async () => {
  const dir = await scratch();
  const path = networkPaths(dir, "demo").daemon;
  assert.equal(await readDaemonInfo(path), null);
  const info = { pid: process.pid, network: "demo", port: 4100, url: "http://127.0.0.1:4100", token: "t".repeat(32), startedAt: "2026-11-30T10:00:00.000Z" };
  await writeDaemonInfo(path, info);
  assert.deepEqual(await readDaemonInfo(path), info);
  assert.equal(await mode(path), 0o600);
  await removeDaemonInfo(path);
  await removeDaemonInfo(path);
  assert.equal(await readDaemonInfo(path), null);
  await appendFile(path, "{}");
  await assert.rejects(readDaemonInfo(path), InvalidFileError);
});

test("the .sandtable folder ignores everything in it, and an existing .gitignore is kept", async () => {
  const dir = await scratch();
  const root = await ensureStateRoot(dir);
  assert.equal(root, join(dir, ".sandtable"));
  assert.match(await readFile(join(root, ".gitignore"), "utf8"), /^\*$/m);
  assert.equal(await mode(root), 0o700);
  await writeFile(join(root, ".gitignore"), "custom\n");
  await ensureStateRoot(dir);
  assert.equal(await readFile(join(root, ".gitignore"), "utf8"), "custom\n");
});

test("a guard from before the machine last booted is stale, even when its process id is in use again", async () => {
  const dir = await scratch();
  const path = networkPaths(dir, "demo").guard;
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  // Written by this very process id, before a reboot.
  const before = await acquireGuard(path, { bootedAt: () => yesterday });
  assert.equal(before.info.bootedAt, yesterday.toISOString());
  const after = await acquireGuard(path, { isAlive: () => true });
  assert.equal(after.info.pid, process.pid);
  // The same boot: held.
  await assert.rejects(acquireGuard(path, { isAlive: () => true }), GuardHeldError);
  await after.release();
});
