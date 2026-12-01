// The run folder: .sandtable/a0/<run id>/, readable by its owner only, with the plan, a log per step,
// the experiments' findings, report.json, and report.md. .sandtable/a0/latest names the latest run,
// which --resume continues. A lock keeps two runs from driving Docker at once.

import { rmSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export function a0Dir(root: string): string {
  return join(root, ".sandtable", "a0");
}

// "20261201-201500": sorts by time, and is a folder name everywhere.
export function newRunId(now: Date = new Date()): string {
  return now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

export interface RunPaths {
  dir: string;
  plan: string;
  reportJson: string;
  reportMd: string;
  logs: string;
  findings: string;
}

export function runPaths(root: string, id: string): RunPaths {
  const dir = join(a0Dir(root), id);
  return {
    dir,
    plan: join(dir, "plan.json"),
    reportJson: join(dir, "report.json"),
    reportMd: join(dir, "report.md"),
    logs: join(dir, "logs"),
    findings: join(dir, "findings"),
  };
}

export async function createRunFolder(root: string, id: string): Promise<RunPaths> {
  const paths = runPaths(root, id);
  await mkdir(a0Dir(root), { recursive: true, mode: 0o700 });
  for (const dir of [paths.dir, paths.logs, paths.findings, join(paths.dir, "prepare")]) await mkdir(dir, { recursive: true, mode: 0o700 });
  return paths;
}

// Written whole and owner-only, so a reader never sees half a file.
export async function writePrivate(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, path);
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writePrivate(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export async function pointLatest(root: string, id: string): Promise<void> {
  await writePrivate(join(a0Dir(root), "latest"), `${id}\n`);
}

export async function latestRun(root: string): Promise<string | null> {
  try {
    const id = (await readFile(join(a0Dir(root), "latest"), "utf8")).trim();
    return /^[\w-]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export interface Lock {
  // Synchronous, so it also works in an exit handler.
  release(): void;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// Takes the run lock, or says which process holds it. A lock left by a process that is gone is taken over.
export async function acquireLock(root: string): Promise<Lock | { heldBy: number }> {
  const path = join(a0Dir(root), "lock");
  await mkdir(a0Dir(root), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.writeFile(`${process.pid}\n`);
      await handle.close();
      return { release: () => rmSync(path, { force: true }) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number((await readFile(path, "utf8").catch(() => "")).trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) return { heldBy: pid };
      await rm(path, { force: true });
    }
  }
  throw new Error(`could not take ${path}`);
}
