// The child process of runSuite: runs the given suite files with node:test and prints the result as
// one JSON line on stdout. Each finished test is reported on stderr as it ends.
//
//   node e2e/harness/run-files.ts [--timeout=<ms>] <file>...

import { collectRun } from "./run.ts";

const args = process.argv.slice(2);
const timeout = args.find((arg) => arg.startsWith("--timeout="));
const files = args.filter((arg) => !arg.startsWith("--"));
const result = await collectRun(files, {
  ...(timeout ? { timeoutMs: Number(timeout.slice("--timeout=".length)) } : {}),
  onTest: (outcome) => process.stderr.write(`  ${outcome.status.padEnd(9)} ${outcome.name} (${Math.round(outcome.durationMs / 1000)} s)\n`),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
