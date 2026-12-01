// Fakes for watch mode's tests: DARs made in memory, a folder watcher and timers the test drives, and
// a dpm that writes what the test says. Only the tests import this.

import { cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32 } from "node:zlib";
import type { FolderWatcher, Timers, WatchFolder } from "./watch-files.ts";
import type { BuildInput, BuildResult, BuildRunner } from "./watch-runner.ts";

export const REPO = join(import.meta.dirname, "..", "..", "..");

// A zip archive of stored entries, as small as a test needs.
export function makeZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.data) >>> 0;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    parts.push(local, entry.data);
    centrals.push(central);
    offset += local.length + entry.data.length;
  }
  const size = centrals.reduce((total, central) => total + central.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  return Buffer.concat([...parts, ...centrals, end]);
}

// A DAR whose manifest names a main package the way damlc does. `salt` makes builds of the same
// package differ, as a changed source does.
export function makeDar(name: string, version: string, packageId: string, salt = ""): Uint8Array {
  const dalf = `${name}-${version}-${packageId}/${name}-${version}-${packageId}.dalf`;
  const manifest = [
    "Manifest-Version: 1.0",
    "Created-By: damlc",
    `Name: ${name}-${version}`,
    "Sdk-Version: 3.4.11",
    `Main-Dalf: ${dalf}`,
    `Dalfs: ${dalf}`,
    "Format: daml-lf",
    "Encryption: non-encrypted",
    "",
  ].join("\r\n");
  return makeZip([
    { name: "META-INF/MANIFEST.MF", data: new TextEncoder().encode(manifest) },
    { name: dalf, data: new TextEncoder().encode(`archive of ${packageId}${salt}`) },
  ]);
}

export const PACKAGE_A = "a".repeat(64);
export const PACKAGE_B = "b".repeat(64);

// A folder watcher the test drives: `emit` sends a change to every watcher of a folder.
export function fakeFolders(): {
  watchFolder: WatchFolder;
  emit(dir: string, path: string | null): void;
  fail(dir: string, error: Error): void;
  open(): string[];
} {
  const watchers: { dir: string; onChange: (path: string | null) => void; onError: (error: Error) => void; closed: boolean }[] = [];
  return {
    watchFolder: (dir, onChange, onError): FolderWatcher => {
      const watcher = { dir, onChange, onError, closed: false };
      watchers.push(watcher);
      return {
        close: () => {
          watcher.closed = true;
        },
      };
    },
    emit(dir, path) {
      for (const watcher of watchers) if (!watcher.closed && watcher.dir === dir) watcher.onChange(path);
    },
    fail(dir, error) {
      for (const watcher of watchers) if (!watcher.closed && watcher.dir === dir) watcher.onError(error);
    },
    open: () => watchers.filter((watcher) => !watcher.closed).map((watcher) => watcher.dir),
  };
}

// Timers that fire when the test says.
export function manualTimers(): Timers & { flush(): void; pending(): number } {
  let next = 0;
  const waiting = new Map<number, () => void>();
  return {
    set(callback) {
      next += 1;
      waiting.set(next, callback);
      return next;
    },
    clear(handle) {
      waiting.delete(handle as number);
    },
    flush() {
      const due = [...waiting.values()];
      waiting.clear();
      for (const callback of due) callback();
    },
    pending: () => waiting.size,
  };
}

export interface FakeDpm {
  runner: BuildRunner;
  calls: BuildInput[];
  // What the next builds do, in order. When none is left, the last one repeats.
  plan: ((input: BuildInput) => Promise<BuildResult>)[];
}

export function writesDar(bytes: Uint8Array, output = "Created the DAR"): (input: BuildInput) => Promise<BuildResult> {
  return async (input) => {
    await mkdir(dirname(input.output), { recursive: true });
    await writeFile(input.output, bytes);
    return { exitCode: 0, output, timedOut: false, aborted: false, error: null };
  };
}

export function fails(output: string, exitCode = 1): (input: BuildInput) => Promise<BuildResult> {
  return async () => ({ exitCode, output, timedOut: false, aborted: false, error: null });
}

// A build that waits until the test releases it, or until it is aborted.
export function held(then: (input: BuildInput) => Promise<BuildResult>): {
  step: (input: BuildInput) => Promise<BuildResult>;
  release(): void;
  started: Promise<void>;
} {
  let release = (): void => undefined;
  let started = (): void => undefined;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const begun = new Promise<void>((done) => {
    started = done;
  });
  return {
    step: async (input) => {
      started();
      await Promise.race([
        gate,
        new Promise<void>((done) => {
          if (input.signal.aborted) done();
          input.signal.addEventListener("abort", () => done(), { once: true });
        }),
      ]);
      if (input.signal.aborted) return { exitCode: null, output: "", timedOut: false, aborted: true, error: null };
      return then(input);
    },
    release: () => release(),
    started: begun,
  };
}

export function fakeDpm(...plan: ((input: BuildInput) => Promise<BuildResult>)[]): FakeDpm {
  const dpm: FakeDpm = {
    calls: [],
    plan,
    runner: async (input) => {
      dpm.calls.push(input);
      const step = dpm.plan.length > 1 ? dpm.plan.shift() : dpm.plan[0];
      if (step === undefined) throw new Error("the fake dpm has nothing to do");
      return step(input);
    },
  };
  return dpm;
}

// A copy of an example's daml/ folder, as an example's project holds it, in `specDir`.
export async function copyExampleDaml(example: "hello" | "template", specDir: string): Promise<string> {
  const target = join(specDir, "daml");
  await cp(join(REPO, "examples", example, "daml"), target, { recursive: true, filter: (source) => !source.includes(`${"/"}.daml`) });
  return target;
}
