import assert from "node:assert/strict";
import { test } from "node:test";
import type { BumpResult, FileChange } from "./bump.ts";
import { manifestFor } from "./fake-upstream.ts";
import { renderReport, type ReportContext } from "./report.ts";

// Made-up versions: upstream version strings belong in stacks/ only.
const PREVIOUS = manifestFor({ id: "splice-9.9.1", version: "9.9.1", repository: "example/upstream", folder: "cluster/compose", tree: {} });
const NEXT = { ...PREVIOUS, id: "splice-9.9.2", splice: "9.9.2", upstream: { ...PREVIOUS.upstream, tag: "9.9.2" } };
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function change(overrides: Partial<FileChange> & Pick<FileChange, "path" | "status">): FileChange {
  return {
    movedFrom: null,
    previous: { sha256: SHA_A, executable: false },
    next: { sha256: SHA_B, executable: false, size: 10 },
    diff: null,
    binary: false,
    coupling: [],
    notes: [],
    ...overrides,
  };
}

function render(files: FileChange[], context: Partial<ReportContext> = {}): string {
  const result: BumpResult = { previous: PREVIOUS, manifest: NEXT, files, notPinned: [] };
  return renderReport(result, { manifestPath: null, reportPath: null, carriedOver: [], suites: { suites: [], missing: [] }, ...context });
}

test("a long diff is cut, with a pointer to the full comparison", () => {
  const diff = `--- a/f\n+++ b/f\n@@ -1,10 +1,10 @@\n${Array.from({ length: 10 }, (_, index) => `-old ${index}\n+new ${index}\n`).join("")}`;
  const report = render([change({ path: "f", status: "changed", diff })], { maxDiffLines: 5 });
  assert.match(report, /```diff\n--- a\/f\n\+\+\+ b\/f\n@@ -1,10 \+1,10 @@\n-old 0\n\+new 0\n```\n/);
  assert.match(
    report,
    /^18 more lines not shown\. See the \[comparison on GitHub\]\(https:\/\/github\.com\/example\/upstream\/compare\/9\.9\.1\.\.\.9\.9\.2\)\.$/m,
  );
});

test("fences are longer than any run of backticks in what they hold", () => {
  const report = render([change({ path: "odd`name", status: "changed", diff: "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-```\n+````\n" })]);
  assert.match(report, /^### `` odd`name ``: changed$/m);
  assert.match(report, /^`````diff\n[\s\S]*\n`````$/m);
});

test("moved, binary, and mode changes are described, and table cells escape pipes", () => {
  const report = render([
    change({
      path: "new/place.yaml",
      status: "moved",
      movedFrom: "old/place.yaml",
      next: { sha256: SHA_A, executable: false, size: 3 },
      coupling: ["A | B."],
      notes: ["Same content as old/place.yaml."],
    }),
    change({ path: "logo.png", status: "changed", binary: true }),
    change({
      path: "run.sh",
      status: "changed",
      previous: { sha256: SHA_A, executable: false },
      next: { sha256: SHA_A, executable: true, size: 3 },
      notes: ["Now executable."],
    }),
    change({ path: "empty.txt", status: "added", previous: null, next: { sha256: SHA_A, executable: false, size: 0 }, diff: "" }),
    change({ path: "same.txt", status: "unchanged" }),
  ]);
  assert.match(report, /^\| `new\/place\.yaml` \| moved from `old\/place\.yaml` \| A \\\| B\. \|$/m);
  assert.match(report, /^### `new\/place\.yaml`: moved from `old\/place\.yaml`\n\nWhy it matters: A \| B\.\n\nSame content as old\/place\.yaml\.$/m);
  assert.match(report, /^sha256 `aaaaaaaaaaaa` to `bbbbbbbbbbbb`\. Not text, so there is no line diff\.$/m);
  assert.match(report, /^Same content\. Now executable\.$/m);
  assert.match(report, /^0 bytes\.\n\nEmpty file\.$/m);
  assert.match(report, /^5 upstream files: 1 unchanged, 2 changed, 1 added, 0 removed, 1 moved\./m);
  assert.match(report, /^## Unchanged \(1\)\n\n- `same\.txt`$/m);
});

test("with nothing changed the report says so in each section", () => {
  const report = render([change({ path: "a", status: "unchanged" })]);
  assert.match(report, /No file Sandtable depends on most changed\./);
  assert.match(report, /^## Review first\n\n.*\n\nNone changed\.$/m);
  assert.match(report, /^No upstream file changed\.$/m);
  assert.match(report, /^No qualification suite was found under `e2e\/`\.$/m);
});

test("lists files in the tracked folders that neither stack pins", () => {
  const result: BumpResult = { previous: PREVIOUS, manifest: NEXT, files: [], notPinned: ["validator/a.txt", "validator/b.txt"] };
  const report = renderReport(result, { manifestPath: null, reportPath: null, carriedOver: [], suites: { suites: [], missing: [] } });
  assert.match(report, /^- Files in the tracked folders that neither stack pins: `validator\/a\.txt`, `validator\/b\.txt`\.$/m);
});

test("names the fields carried over from the previous stack", () => {
  const report = render([], {
    carriedOver: [
      { field: "canton", option: "--canton" },
      { field: "damlSdk", option: "--daml-sdk" },
    ],
  });
  assert.match(report, /^\| Canton \| 9\.8\.1 \| 9\.8\.1 \(carried over\) \|$/m);
  assert.match(report, /^\| Splice \| 9\.9\.1 \| 9\.9\.2 \|$/m);
  assert.match(report, /^Canton and Daml SDK are the previous stack's, because no option named them\. .* pass `--canton` and `--daml-sdk` if they differ\.$/m);
});
