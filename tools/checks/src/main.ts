// Runs the repository checks and exits non-zero if any fails.
//
//   node tools/checks/src/main.ts [--root <dir>] [allowlist] [boundaries]
//
// With no check named, runs all of them. --root defaults to the repository this file is in.

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkAllowlist } from "./allowlist.ts";
import { checkBoundaries } from "./boundaries.ts";
import { formatViolation, type CheckResult } from "./files.ts";
import { CONTENT_RULES, IMPORT_RULES } from "./rules.ts";

const CHECKS: Readonly<Record<string, (root: string) => Promise<CheckResult>>> = {
  allowlist: checkAllowlist,
  boundaries: checkBoundaries,
};

const RULE_TEXT = new Map<string, string>([
  ["dependency-allowlist", "Every package.json lists only packages from dependency-allowlist.json, each in the section its kind belongs in."],
  ...[...IMPORT_RULES, ...CONTENT_RULES].map((rule) => [rule.id, rule.rule] as const),
]);

const { values, positionals } = parseArgs({ options: { root: { type: "string" } }, allowPositionals: true });
const root = resolve(values.root ?? resolve(import.meta.dirname, "../../.."));
const selected = positionals.length > 0 ? positionals : Object.keys(CHECKS);

let failed = false;
const broken = new Set<string>();
for (const name of selected) {
  const check = CHECKS[name];
  if (!check) {
    console.error(`unknown check "${name}". Known checks: ${Object.keys(CHECKS).join(", ")}`);
    process.exit(2);
  }
  let result: CheckResult;
  try {
    result = await check(root);
  } catch (error) {
    // A check that cannot run fails. It never reports a pass it did not establish.
    console.error(`${name}: could not run: ${error instanceof Error ? error.message : String(error)}`);
    failed = true;
    continue;
  }
  for (const violation of result.violations) {
    console.error(formatViolation(violation));
    broken.add(violation.rule);
  }
  const count = result.violations.length;
  console.log(`${name}: ${result.summary}, ${count === 0 ? "no violations" : `${count} violation${count === 1 ? "" : "s"}`}`);
  if (count > 0) failed = true;
}

if (broken.size > 0) {
  console.error("\nRules broken:");
  for (const id of broken) console.error(`  [${id}] ${RULE_TEXT.get(id) ?? ""}`);
  console.error("See tools/README.md.");
}
process.exitCode = failed ? 1 : 0;
