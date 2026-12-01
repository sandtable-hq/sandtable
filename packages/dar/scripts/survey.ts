// Reads every DAR in a folder and reports how many decode fully, partly, or not at all, and why.
// Run by hand against a folder of real DARs, such as those in a stack's images; it is not a test.
//
//   node packages/dar/scripts/survey.ts <proto folder> <DAR folder> [--json <file>]
//
// The proto folder is a stack's proto cache or fixtures/<stack>/protos. "Fully" means every archive
// decoded, nothing was marked unsupported, and no package has problems. Signatories and observers
// that could not be read are counted on their own: they do not stop a form from being generated.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createDarReader, darOutcome, type DarOutcome } from "../src/index.ts";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { json: { type: "string" } } });
const [protoDir, darDir] = positionals;
if (protoDir === undefined || darDir === undefined) {
  console.error("usage: node packages/dar/scripts/survey.ts <proto folder> <DAR folder> [--json <file>]");
  process.exit(2);
}

const reader = await createDarReader(protoDir);
const files = (await readdir(darDir)).filter((name) => name.endsWith(".dar")).sort();
const results: { file: string; outcome: DarOutcome; ms: number }[] = [];
const reasons = new Map<string, number>();
const partyReasons = new Map<string, number>();
let archives = 0;
let templates = 0;
let choices = 0;
let interfaces = 0;
let unreadableParties = 0;
let slowest = { file: "", ms: 0 };
const versions = new Map<string, number>();
const packages = new Set<string>();

const started = performance.now();
for (const file of files) {
  const bytes = new Uint8Array(await readFile(join(darDir, file)));
  const t0 = performance.now();
  const outcome = darOutcome(() => reader.read(bytes));
  const ms = performance.now() - t0;
  if (ms > slowest.ms) slowest = { file, ms };
  results.push({ file, outcome, ms });
  for (const reason of outcome.reasons) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  if (outcome.contents === null) continue;
  for (const archive of outcome.contents.archives) {
    archives++;
    if (archive.status !== "decoded") continue;
    packages.add(archive.package.packageId);
    versions.set(archive.package.lfVersion, (versions.get(archive.package.lfVersion) ?? 0) + 1);
    for (const mod of archive.package.modules) {
      interfaces += mod.interfaces.length;
      for (const template of mod.templates) {
        templates++;
        choices += template.choices.length;
        for (const parties of [template.signatories, template.observers]) {
          if (parties.readable) continue;
          unreadableParties++;
          const key = parties.reason.replace(/[0-9a-f]{64}/g, "<id>").replace(/ [A-Z][\w.]*:[\w.$]+,/, " <value>,");
          partyReasons.set(key, (partyReasons.get(key) ?? 0) + 1);
        }
      }
    }
  }
}

const count = (status: DarOutcome["status"]): number => results.filter((result) => result.outcome.status === status).length;
console.log(`${files.length} DARs in ${Math.round(performance.now() - started)} ms (slowest ${slowest.file}, ${Math.round(slowest.ms)} ms)`);
console.log(`  fully decoded:  ${count("full")}`);
console.log(`  partly decoded: ${count("partial")}`);
console.log(`  not decoded:    ${count("none")}`);
console.log(`${archives} archives (${packages.size} distinct packages), ${templates} templates, ${choices} choices, ${interfaces} interfaces`);
console.log(`Daml-LF versions of the archives: ${[...versions].map(([version, n]) => `${version}: ${n}`).join(", ")}`);
console.log(`signatories or observers not readable: ${unreadableParties} of ${templates * 2}`);
for (const [reason, n] of [...partyReasons].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${n}  ${reason}`);
if (reasons.size > 0) {
  console.log("why not fully decoded (DARs per reason):");
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${n}  ${reason}`);
}
if (values.json !== undefined) {
  await writeFile(
    values.json,
    JSON.stringify(
      results.map(({ file, outcome, ms }) => ({ file, status: outcome.status, reasons: outcome.reasons, ms: Math.round(ms) })),
      null,
      2,
    ),
  );
}
