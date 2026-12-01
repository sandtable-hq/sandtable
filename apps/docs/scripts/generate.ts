// Writes the reference pages generated from the code into docs/site.
//
//   npm run docs:generate            writes every generated page
//   npm run docs:generate -- --check  writes nothing; exits 1 and names the pages that are out of date
//
// The root npm test runs the same check (generate.test.ts).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT, runGenerators } from "./generators.ts";

const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

let pages;
try {
  pages = await runGenerators({ root: REPO_ROOT });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

let stale = 0;
for (const page of pages) {
  const target = join(REPO_ROOT, page.path);
  const current = await readFile(target, "utf8").catch(() => null);
  if (current === page.content) continue;
  if (values.check) {
    console.error(`${page.path} is out of date. Run: npm run docs:generate`);
    stale++;
    continue;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, page.content);
  console.log(`wrote ${page.path}`);
}

if (stale === 0) console.log(`${pages.length} generated pages are up to date`);
process.exitCode = stale > 0 ? 1 : 0;
