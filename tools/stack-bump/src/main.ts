// Creates the stack manifest for a new upstream tag and a review report of what changed.
//
//   node tools/stack-bump/src/main.ts --from <stack-id> --to-tag <tag> [--id <new-stack-id>]
//     [--splice <version>] [--canton <version>] [--daml-sdk <version>] [--dry-run]
//
// Prints the report on standard output, and writes stacks/<id>.json and stacks/<id>.bump.md unless
// --dry-run is given. Lists the qualification suites to run and runs none. See README.md.

import { resolve } from "node:path";
import { UPSTREAM_FILES } from "@sandtable/layout-shared";
import { parseCommandLine, USAGE, UsageError, type CommandLine } from "./cli.ts";
import { runStackBump } from "./run.ts";
import { BumpError, type Fetch } from "./upstream.ts";

let commandLine: CommandLine;
try {
  commandLine = parseCommandLine(process.argv.slice(2), resolve(import.meta.dirname, "../../.."));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`${error.message}\n\n${USAGE}`);
  process.exit(2);
}
if (commandLine.help) {
  console.log(USAGE);
  process.exit(0);
}

const globalFetch: Fetch = (url, init) => fetch(url, init);

try {
  const { report, manifestPath, reportPath } = await runStackBump({
    ...commandLine,
    fetch: globalFetch,
    token: process.env["GITHUB_TOKEN"],
    layoutFiles: UPSTREAM_FILES,
  });
  process.stdout.write(report);
  console.error(manifestPath === null ? "Dry run: nothing was written." : `Wrote ${manifestPath} and ${reportPath}.`);
} catch (error) {
  // Nothing was written: every failure happens before the first write, and a failed write removes
  // what it wrote.
  console.error(`stack-bump failed: ${error instanceof Error ? error.message : String(error)}`);
  if (!(error instanceof BumpError) && error instanceof Error && error.stack !== undefined) console.error(error.stack);
  process.exitCode = 1;
}
