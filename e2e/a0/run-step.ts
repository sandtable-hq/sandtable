// The child process of one `npm run a0` step: runs the step's test files (collect.ts) and prints the
// result as one JSON line on stdout. Progress and notes go to stderr, which the runner keeps in the
// step's log and shows a line per finished test of.
//
//   node e2e/a0/run-step.ts <file>...

import { runStep } from "./collect.ts";

const result = await runStep(process.argv.slice(2), (line) => process.stderr.write(`${line}\n`));
process.stdout.write(`${JSON.stringify(result)}\n`);
