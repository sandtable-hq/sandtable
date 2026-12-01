// Runs qualification suites against a real network and records the results.
//
//   npm run qualify -- <suite>... [--stack <id>] [--no-record] [--keep] [--root <dir>]
//
// For each suite, runs e2e/<suite>/*.qual.ts one file at a time with node:test, writes a report to
// .sandtable/qualification/reports/, and, when the suite is a capability, records the result in
// stacks/<stack>.qualification.json. --no-record skips that, for a trial run. --keep leaves each
// suite's network running. Needs Docker, memory for the networks, and apps/daemon. See e2e/README.md.

import { mkdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CAPABILITIES, type Capability } from "@sandtable/model";
import { QUAL_ENV } from "./context.ts";
import { qualificationPath, recordQualification, resolveStack, toolVersions, writeAtomically } from "./record.ts";
import { runSuite, suiteFiles } from "./run.ts";

const { values, positionals } = parseArgs({
  options: {
    stack: { type: "string" },
    record: { type: "boolean", default: true },
    keep: { type: "boolean", default: false },
    root: { type: "string" },
  },
  allowPositionals: true,
  allowNegative: true,
});

const root = resolve(values.root ?? join(import.meta.dirname, "..", ".."));
if (positionals.length === 0) {
  console.error(`name the suites to run. Capabilities: ${CAPABILITIES.join(", ")}`);
  process.exit(2);
}

const stack = await resolveStack(root, values.stack);
let failed = false;
for (const suite of positionals) {
  const files = await suiteFiles(join(root, "e2e"), suite);
  const workdir = join(root, ".sandtable", "qualification", suite);
  await mkdir(workdir, { recursive: true });
  process.env[QUAL_ENV.root] = root;
  process.env[QUAL_ENV.stack] = stack;
  process.env[QUAL_ENV.workdir] = workdir;
  process.env[QUAL_ENV.keep] = values.keep ? "1" : "0";

  console.log(`${suite}: ${files.length} file${files.length === 1 ? "" : "s"} on stack ${stack}`);
  const startedAt = new Date();
  const result = await runSuite(files);
  const finishedAt = new Date();
  const tools = await toolVersions(root);

  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const reportPath = join(root, ".sandtable", "qualification", "reports", `${suite}-${stamp}.json`);
  await writeAtomically(
    reportPath,
    `${JSON.stringify({ suite, stack, passed: result.passed, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), tools, counts: result.counts, tests: result.tests }, null, 2)}\n`,
  );

  for (const test of result.tests.filter((outcome) => outcome.detail !== null)) console.log(`  ${test.status} ${test.name}: ${test.detail}`);
  const { counts } = result;
  console.log(
    `${suite}: ${result.passed ? "passed" : "not passed"} (${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.todo} todo, ${counts.cancelled} cancelled). Report: ${relative(root, reportPath)}`,
  );

  const capability = (CAPABILITIES as readonly string[]).includes(suite) ? (suite as Capability) : null;
  if (values.record && capability && counts.tests > 0) {
    const path = qualificationPath(root, stack);
    await recordQualification(path, stack, capability, { passed: result.passed, at: finishedAt.toISOString(), tools, report: relative(root, reportPath) });
    console.log(`${suite}: recorded in ${relative(root, path)}`);
  }
  if (!result.passed) failed = true;
}
process.exitCode = failed ? 1 : 0;
