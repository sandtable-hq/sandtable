// Runs one step in a child process: e2e/a0/run-step.ts with the step's files and environment, in a
// process group of its own, so the terminal's Ctrl-C reaches only the runner, which then stops the
// step's whole group (the test process, the daemon it started, and any Compose client) on purpose.
// Everything the child prints on stderr goes to the step's log, redacted; a line per finished test
// also goes to the terminal.

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { redact } from "../harness/findings.ts";
import type { TestOutcome, TestStatus } from "../harness/run.ts";
import type { StepRun } from "./collect.ts";

export const RUN_STEP = join(import.meta.dirname, "run-step.ts");
const PROGRESS = /^ {2}(passed|failed|skipped|todo|cancelled)\s+(.*) \((\d+) s\)$/;

export interface ChildOptions {
  cwd: string;
  // The command and its arguments. Defaults to run-step.ts with the files.
  args: string[];
  env: NodeJS.ProcessEnv;
  logFile: string;
  onTest?: (line: string) => void;
  // Aborting it stops the step: SIGTERM to its group, then SIGKILL after the grace period.
  signal?: AbortSignal;
  timeoutMs?: number;
  graceMs?: number;
}

export interface ChildOutcome {
  // The result the child printed, or null when it ended without one.
  result: StepRun | null;
  interrupted: boolean;
  timedOut: boolean;
  exitCode: number | null;
  // Tests that finished, read from the progress lines: what is known of a step that left no result.
  finished: TestOutcome[];
  // The child's stdout, when it was not a result.
  output: string;
}

export function stepArgs(files: readonly string[]): string[] {
  return ["--disable-warning=ExperimentalWarning", RUN_STEP, ...files];
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

// Stops what is left of a process group: SIGTERM, then SIGKILL once the grace period is over.
export async function stopGroup(pid: number, graceMs: number): Promise<void> {
  if (!signalGroup(pid, "SIGTERM")) return;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (!signalGroup(pid, 0)) return;
  }
  signalGroup(pid, "SIGKILL");
}

export async function runChild(options: ChildOptions): Promise<ChildOutcome> {
  const graceMs = options.graceMs ?? 30_000;
  const log = createWriteStream(options.logFile, { flags: "a", mode: 0o600 });
  const child = spawn(process.execPath, options.args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const finished: TestOutcome[] = [];
  let stdout = "";
  let interrupted = false;
  let timedOut = false;
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  const lines = createInterface({ input: child.stderr });
  lines.on("line", (line) => {
    log.write(`${redact(line)}\n`);
    const match = PROGRESS.exec(line);
    if (match) {
      finished.push({ name: match[2] ?? "", file: "", status: (match[1] ?? "failed") as TestStatus, durationMs: Number(match[3]) * 1000, detail: null });
      options.onTest?.(redact(line));
    }
  });

  const pid = child.pid;
  const stop = (): void => {
    if (pid !== undefined) void stopGroup(pid, graceMs);
  };
  const onAbort = (): void => {
    interrupted = true;
    stop();
  };
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  const timer =
    options.timeoutMs === undefined
      ? null
      : setTimeout(() => {
          timedOut = true;
          stop();
        }, options.timeoutMs);

  const exitCode = await new Promise<number | null>((resolve) => {
    child.once("error", (error) => {
      log.write(`could not start the step: ${error.message}\n`);
      resolve(null);
    });
    child.once("close", (code) => resolve(code));
  });
  if (timer) clearTimeout(timer);
  options.signal?.removeEventListener("abort", onAbort);
  // A step whose test process died can leave its daemon behind in the group. Stop it, so two daemons
  // never manage one network.
  if (pid !== undefined) await stopGroup(pid, graceMs);
  await new Promise<void>((resolve) => log.end(() => resolve()));

  let result: StepRun | null = null;
  const last = stdout.trim().split("\n").pop() ?? "";
  if (!interrupted && !timedOut) {
    try {
      result = JSON.parse(last) as StepRun;
    } catch {
      result = null;
    }
  }
  return { result, interrupted, timedOut, exitCode, finished, output: result === null ? redact(stdout.slice(-2000)) : "" };
}
