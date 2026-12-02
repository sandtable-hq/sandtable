// Runs the files of one qualification suite with node:test, one file at a time, and reports every
// top-level test. A suite passes only when at least one test ran, nothing failed or was cancelled,
// and nothing was skipped or left as todo: a check that did not run proves nothing.

import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { run } from "node:test";

export type TestStatus = "passed" | "failed" | "skipped" | "todo" | "cancelled";

export interface TestOutcome {
  name: string;
  // Relative to the suite's folder.
  file: string;
  status: TestStatus;
  durationMs: number;
  // Why it failed, or why it was skipped.
  detail: string | null;
}

export interface SuiteCounts {
  tests: number;
  passed: number;
  failed: number;
  cancelled: number;
  skipped: number;
  todo: number;
}

export interface SuiteRun {
  passed: boolean;
  counts: SuiteCounts;
  tests: TestOutcome[];
}

export const QUAL_SUFFIX = ".qual.ts";

// The suite's files: e2e/<suite>/*.qual.ts, sorted.
export async function suiteFiles(e2eDir: string, suite: string): Promise<string[]> {
  if (!/^[A-Za-z][\w-]*$/.test(suite) || suite === "harness" || suite === "spike") throw new Error(`"${suite}" is not a suite name`);
  let names: string[];
  try {
    names = await readdir(join(e2eDir, suite));
  } catch {
    throw new Error(`no suite folder e2e/${suite}`);
  }
  const files = names.filter((name) => name.endsWith(QUAL_SUFFIX)).sort();
  if (files.length === 0) throw new Error(`e2e/${suite} has no ${QUAL_SUFFIX} files`);
  return files.map((name) => join(e2eDir, suite, name));
}

export function verdict(counts: SuiteCounts): boolean {
  return counts.passed > 0 && counts.failed === 0 && counts.cancelled === 0 && counts.skipped === 0 && counts.todo === 0;
}

interface TestEventData {
  name: string;
  nesting: number;
  file?: string;
  skip?: string | boolean;
  todo?: string | boolean;
  details?: { duration_ms?: number; error?: unknown };
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? error.cause : error;
    return cause.message;
  }
  return String(error);
}

// Runs the files in a child process. node:test refuses to run files from inside a test process (it
// sees NODE_TEST_CONTEXT), so the child gets an environment without it. Progress goes to stderr.
export async function runSuite(files: readonly string[], options: { timeoutMs?: number } = {}): Promise<SuiteRun> {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [
    "--disable-warning=ExperimentalWarning",
    join(import.meta.dirname, "run-files.ts"),
    ...(options.timeoutMs !== undefined ? [`--timeout=${options.timeoutMs}`] : []),
    ...files,
  ];
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "inherit"] });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  const line = stdout.trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(line) as SuiteRun;
  } catch {
    throw new Error(`the suite runner exited with ${code} without a result: ${stdout.slice(-500)}`);
  }
}

// Runs the files in this process and reports each finished top-level test.
export async function collectRun(files: readonly string[], options: { timeoutMs?: number; onTest?: (outcome: TestOutcome) => void } = {}): Promise<SuiteRun> {
  const tests: TestOutcome[] = [];
  let counts: SuiteCounts | null = null;
  // forceExit: a file whose tests and hooks have all finished exits even when a handle it opened is
  // still open, instead of holding the suite until its timeout.
  const stream = run({ files: [...files], concurrency: 1, forceExit: true, ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}) });
  const base = (file: string | undefined): string => (file ? (file.split("/").pop() ?? file) : "");
  for await (const event of stream) {
    if (event.type === "test:pass" || event.type === "test:fail") {
      const data = event.data as TestEventData;
      if (data.nesting !== 0) continue;
      const skipped = data.skip !== undefined && data.skip !== false;
      const todo = data.todo !== undefined && data.todo !== false;
      const status: TestStatus = event.type === "test:fail" ? "failed" : skipped ? "skipped" : todo ? "todo" : "passed";
      const reason = skipped ? data.skip : todo ? data.todo : undefined;
      const outcome: TestOutcome = {
        name: data.name,
        file: base(data.file),
        status,
        durationMs: Math.round(data.details?.duration_ms ?? 0),
        detail: status === "failed" ? describe(data.details?.error) : typeof reason === "string" ? reason : null,
      };
      tests.push(outcome);
      options.onTest?.(outcome);
    } else if (event.type === "test:summary") {
      const data = event.data as { file?: string; counts: SuiteCounts };
      // The summary without a file is the one for the whole run.
      if (data.file === undefined) counts = { ...data.counts };
    }
  }
  const final = counts ?? {
    tests: tests.length,
    passed: tests.filter((test) => test.status === "passed").length,
    failed: tests.filter((test) => test.status === "failed").length,
    cancelled: 0,
    skipped: tests.filter((test) => test.status === "skipped").length,
    todo: tests.filter((test) => test.status === "todo").length,
  };
  const summary: SuiteCounts = {
    tests: final.tests,
    passed: final.passed,
    failed: final.failed,
    cancelled: final.cancelled,
    skipped: final.skipped,
    todo: final.todo,
  };
  return { passed: verdict(summary), counts: summary, tests };
}
