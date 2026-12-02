// Runs one `npm run a0` step's test files with node:test, one at a time, in the step's child process
// (run-step.ts). It writes a line per finished top-level test, as e2e/harness/run-files.ts does, and
// what the tests printed or reported as diagnostics, prefixed with "    | ", for the step's log and
// the report. It judges the run the way the harness does (verdict in e2e/harness/run.ts): a step
// passes only when tests ran and none failed, was cancelled, skipped, or left as todo.

import { run } from "node:test";
import { redact } from "../harness/findings.ts";
import { verdict, type SuiteCounts, type TestOutcome, type TestStatus } from "../harness/run.ts";

export const NOTE_PREFIX = "    | ";
const MAX_NOTES = 300;
const MAX_NOTE = 500;

export interface StepRun {
  passed: boolean;
  counts: SuiteCounts;
  tests: TestOutcome[];
  // What the tests printed and their diagnostics, redacted, in order, at most MAX_NOTES lines.
  notes: string[];
}

interface EventData {
  name?: string;
  nesting?: number;
  file?: string;
  message?: string;
  skip?: string | boolean;
  todo?: string | boolean;
  details?: { duration_ms?: number; error?: unknown };
  counts?: SuiteCounts;
}

// The runner's own summary, which node:test reports as diagnostics too.
const SUMMARY = /^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [\d.]+$/;

function describe(error: unknown): string {
  if (error instanceof Error) return (error.cause instanceof Error ? error.cause : error).message;
  return String(error);
}

export async function runStep(files: readonly string[], write: (line: string) => void): Promise<StepRun> {
  const tests: TestOutcome[] = [];
  const notes: string[] = [];
  let counts: SuiteCounts | null = null;
  const note = (text: string): void => {
    for (const line of redact(text).split("\n")) {
      if (line.trim() === "") continue;
      const clipped = line.length > MAX_NOTE ? `${line.slice(0, MAX_NOTE)}...` : line;
      write(`${NOTE_PREFIX}${clipped}`);
      if (notes.length < MAX_NOTES) notes.push(clipped);
    }
  };
  const base = (file: string | undefined): string => (file ? (file.split("/").pop() ?? file) : "");
  // forceExit: a test file whose tests and hooks have all finished exits even when something it
  // opened is still open, such as a WebSocket that never completed its handshake. Without it the
  // step waits for its timeout, though every answer is in (E15's first live run did).
  for await (const event of run({ files: [...files], concurrency: 1, forceExit: true })) {
    const data = event.data as EventData;
    if (event.type === "test:pass" || event.type === "test:fail") {
      if (data.nesting !== 0) continue;
      const skipped = data.skip !== undefined && data.skip !== false;
      const todo = data.todo !== undefined && data.todo !== false;
      const status: TestStatus = event.type === "test:fail" ? "failed" : skipped ? "skipped" : todo ? "todo" : "passed";
      const reason = skipped ? data.skip : todo ? data.todo : undefined;
      const outcome: TestOutcome = {
        name: data.name ?? "",
        file: base(data.file),
        status,
        durationMs: Math.round(data.details?.duration_ms ?? 0),
        detail: status === "failed" ? redact(describe(data.details?.error)) : typeof reason === "string" ? reason : null,
      };
      tests.push(outcome);
      write(`  ${status.padEnd(9)} ${outcome.name} (${Math.round(outcome.durationMs / 1000)} s)`);
    } else if (event.type === "test:diagnostic") {
      if (typeof data.message === "string" && !SUMMARY.test(data.message)) note(data.message);
    } else if (event.type === "test:stdout" || event.type === "test:stderr") {
      if (typeof data.message === "string") note(data.message);
    } else if (event.type === "test:summary") {
      if (data.file === undefined && data.counts) counts = { ...data.counts };
    }
  }
  const final: SuiteCounts = counts ?? {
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
  return { passed: verdict(summary), counts: summary, tests, notes };
}
