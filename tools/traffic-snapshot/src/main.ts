// Refreshes stacks/networks/<network>.json from one of the network's Scans (PLAN.md section 17,
// "Keeping it current"). A maintainer runs it and reviews the change like any other.
//
//   npm run traffic:snapshot -- --scan <url> | --dso <url> [--network mainnet] [--dry-run]
//
// Makes one GET: of <url>/api/scan/v1/dso with --scan, of <url> as written with --dso. Prints what
// changed, and writes the file unless --dry-run.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { readDsoTraffic, readScanTraffic } from "@sandtable/canton-client";
import { TrafficSnapshotSchema, type TrafficSnapshot } from "@sandtable/model";
import { changes, parseCommandLine, snapshotFrom, USAGE, UsageError, type CommandLine } from "./snapshot.ts";

const root = resolve(import.meta.dirname, "../../..");

let line: CommandLine;
try {
  line = parseCommandLine(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`${error.message}\n\n${USAGE}`);
  process.exit(2);
}
if (line.help) {
  console.log(USAGE);
  process.exit(0);
}

const path = join(root, "stacks", "networks", `${line.network}.json`);
let previous: TrafficSnapshot | null = null;
try {
  previous = TrafficSnapshotSchema.parse(JSON.parse(await readFile(path, "utf8")));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    console.error(`${relative(root, path)} is not a snapshot Sandtable can read: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

try {
  const now = new Date();
  const url = line.scan ?? line.dso ?? "";
  const read = line.scan !== null ? await readScanTraffic({ scanUrl: line.scan, now }) : await readDsoTraffic({ dsoUrl: url, now });
  const next = snapshotFrom(read, { network: line.network, url, readAt: now.toISOString(), previous });
  console.log(`${line.network}, read from ${url} at ${next.readAt}:`);
  for (const change of changes(previous, next)) console.log(`  ${change}`);
  if (line.dryRun) {
    console.error("Dry run: nothing was written.");
  } else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(next, null, 2)}\n`);
    console.error(`Wrote ${relative(root, path)}. Review it, and commit it with its source.`);
  }
} catch (error) {
  console.error(`Nothing was written: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
