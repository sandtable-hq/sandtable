import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { fakeUpstream, manifestFor, type FakeTree, type FakeUpstreamOptions } from "./fake-upstream.ts";
import { runStackBump, type RunOptions } from "./run.ts";
import { BumpError } from "./upstream.ts";

// Made-up versions: upstream version strings belong in stacks/ only.
const REPO = "example/upstream";
const FOLDER = "cluster/compose";
const OLD = "9.9.1";
const NEW = "9.9.2";
const OLD_ID = `splice-${OLD}`;
const NEW_ID = `splice-${NEW}`;

const OLD_TREE: FakeTree = {
  "localnet/compose.yaml": { content: "services:\n  canton:\n    image: canton\n" },
  "localnet/env/common.env": { content: "DB_USER=cnadmin\n" },
  "validator/start.sh": { content: "#!/bin/sh\nexport A=1\n", executable: true },
  "validator/old.conf": { content: "old = true\n" },
};
const NEW_TREE: FakeTree = {
  ...OLD_TREE,
  "localnet/compose.yaml": { content: "services:\n  canton:\n    image: canton-next\n" },
  "validator/new.conf": { content: "new = true\n" },
};
delete NEW_TREE["validator/old.conf"];

const PREVIOUS = manifestFor({ id: OLD_ID, version: OLD, repository: REPO, folder: FOLDER, tree: OLD_TREE });
const PREVIOUS_TEXT = `${JSON.stringify(PREVIOUS, null, 2)}\n`;

async function repository(t: TestContext, previous: string = PREVIOUS_TEXT): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "st-stack-bump-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "stacks"));
  await writeFile(join(root, "stacks", `${OLD_ID}.json`), previous);
  for (const [suite, files] of Object.entries({
    lifecycle: ["lifecycle.qual.ts"],
    ledger: ["ledger.qual.ts"],
    "shared-layout": ["render.qual.ts"],
    harness: ["main.ts"],
  })) {
    await mkdir(join(root, "e2e", suite), { recursive: true });
    for (const file of files) await writeFile(join(root, "e2e", suite, file), "");
  }
  return root;
}

function options(root: string, overrides: Partial<RunOptions> = {}, upstream: Partial<FakeUpstreamOptions> = {}): RunOptions {
  const fake = fakeUpstream({ repository: REPO, folder: FOLDER, tags: { [OLD]: OLD_TREE, [NEW]: NEW_TREE }, ...upstream });
  return { root, from: OLD_ID, tag: NEW, canton: "9.8.2", damlSdk: "9.7.2", fetch: fake.fetch, layoutFiles: ["localnet/compose.yaml"], ...overrides };
}

async function stacks(root: string): Promise<string[]> {
  return (await readdir(join(root, "stacks"))).sort();
}

test("writes the manifest and the report next to the previous one, and leaves the previous one alone", async (t) => {
  const root = await repository(t);
  const run = await runStackBump(options(root));
  assert.deepEqual(await stacks(root), [`${OLD_ID}.json`, `${NEW_ID}.bump.md`, `${NEW_ID}.json`]);
  assert.equal(run.manifestPath, join(root, "stacks", `${NEW_ID}.json`));
  assert.equal(await readFile(join(root, "stacks", `${OLD_ID}.json`), "utf8"), PREVIOUS_TEXT);

  const text = await readFile(join(root, "stacks", `${NEW_ID}.json`), "utf8");
  const written: StackManifest = StackManifestSchema.parse(JSON.parse(text));
  assert.equal(text, `${JSON.stringify(written, null, 2)}\n`);
  assert.deepEqual(written, run.result.manifest);
  assert.deepEqual(
    { id: written.id, splice: written.splice, canton: written.canton, damlSdk: written.damlSdk, minCompose: written.minCompose, upstream: written.upstream },
    { id: NEW_ID, splice: NEW, canton: "9.8.2", damlSdk: "9.7.2", minCompose: PREVIOUS.minCompose, upstream: { repository: REPO, tag: NEW, path: FOLDER } },
  );
  assert.deepEqual(Object.keys(written.upstreamFiles), ["localnet/compose.yaml", "localnet/env/common.env", "validator/new.conf", "validator/start.sh"]);
  assert.equal(await readFile(join(root, "stacks", `${NEW_ID}.bump.md`), "utf8"), run.report);
});

test("the report lists every file's fate, the files to review first, and the suites to run", async (t) => {
  const root = await repository(t);
  const { report } = await runStackBump(options(root));
  assert.match(report, /^# Stack bump: `splice-9\.9\.1` to `splice-9\.9\.2`$/m);
  assert.match(report, /\[Compare on GitHub\]\(https:\/\/github\.com\/example\/upstream\/compare\/9\.9\.1\.\.\.9\.9\.2\)/);
  assert.match(report, /^Wrote `stacks\/splice-9\.9\.2\.json` and this report, `stacks\/splice-9\.9\.2\.bump\.md`\. The previous manifest is unchanged\.$/m);
  assert.match(report, /^5 upstream files: 2 unchanged, 1 changed, 1 added, 1 removed, 0 moved\. The new manifest pins 4 files\. 1 change touches files/m);
  assert.match(report, /^\| `localnet\/compose\.yaml` \| changed \| The shared layout reads or mounts this file/m);
  assert.doesNotMatch(report, /^\| `validator\/new\.conf`/m);
  assert.match(report, /^### `localnet\/compose\.yaml`: changed$/m);
  // prettier-ignore
  const diff = [
    "```diff",
    "--- a/localnet/compose.yaml",
    "+++ b/localnet/compose.yaml",
    "@@ -1,3 +1,3 @@",
    " services:",
    "   canton:",
    "-    image: canton",
    "+    image: canton-next",
    "```",
  ].join("\n");
  assert.ok(report.includes(`\n${diff}\n`), report);
  assert.match(report, /^### `validator\/new\.conf`: added$/m);
  assert.match(report, /^### `validator\/old\.conf`: removed$/m);
  assert.match(report, /^## Unchanged \(2\)\n\n- `localnet\/env\/common\.env`\n- `validator\/start\.sh`$/m);
  assert.match(report, /^```sh\nnpm run qualify -- lifecycle --stack splice-9\.9\.2\nnpm run qualify -- ledger --stack splice-9\.9\.2\n```$/m);
  assert.match(report, /^```sh\nnpm run qualify -- shared-layout --stack splice-9\.9\.2\n```$/m);
  assert.match(report, /stack-bump does not run these/);
  assert.match(report, /Capabilities with no suite yet, which stay unqualified on this stack: recovery, permissions, privacy, hosting, multiSync, traffic\./);
  assert.match(report, /\| Minimum Compose \| 9\.0\.0 \| 9\.0\.0 \(carried over\) \|/);
  assert.match(report, /Minimum Compose is the previous stack's, because no option named it\. .* pass `--min-compose` if it differs\./);
  assert.match(report, /OpenAPI entries .* not pinned/);
});

test("a dry run prints the same report and writes nothing", async (t) => {
  const root = await repository(t);
  const run = await runStackBump(options(root, { dryRun: true }));
  assert.deepEqual(await stacks(root), [`${OLD_ID}.json`]);
  assert.equal(run.manifestPath, null);
  assert.match(run.report, /^Dry run: nothing was written\.$/m);
});

test("a failed fetch writes nothing", async (t) => {
  const root = await repository(t);
  const failing = options(root, {}, { failures: { [`https://raw.githubusercontent.com/${REPO}/${NEW}/${FOLDER}/validator/new.conf`]: { status: 502 } } });
  await assert.rejects(runStackBump(failing), (error) => error instanceof BumpError && /HTTP 502/.test(error.message));
  assert.deepEqual(await stacks(root), [`${OLD_ID}.json`]);
  assert.equal(await readFile(join(root, "stacks", `${OLD_ID}.json`), "utf8"), PREVIOUS_TEXT);
});

test("the new id and Splice version follow the tag, and an explicit --id wins", async (t) => {
  const root = await repository(t);
  const run = await runStackBump(options(root, { dryRun: true }));
  assert.equal(run.result.manifest.id, NEW_ID);
  const named = await runStackBump(options(root, { dryRun: true, id: "custom-stack", splice: "9.9.2-rc1" }));
  assert.equal(named.result.manifest.id, "custom-stack");
  assert.equal(named.result.manifest.splice, "9.9.2-rc1");
});

test("refuses to replace a manifest, to reuse the previous id, and to read a bad previous manifest", async (t) => {
  const root = await repository(t);
  await writeFile(join(root, "stacks", `${NEW_ID}.bump.md`), "an earlier report\n");
  await assert.rejects(runStackBump(options(root)), /splice-9\.9\.2\.bump\.md exists already/);
  await assert.rejects(runStackBump(options(root, { id: OLD_ID })), /same as the previous one/);
  await assert.rejects(runStackBump(options(root, { id: "../escape" })), /is not a stack id/);
  await assert.rejects(runStackBump(options(root, { id: "next.qualification" })), /would name a qualification record/);
  await assert.rejects(runStackBump(options(root, { from: "splice-0.0.0" })), /there is no stack manifest/);
  await assert.rejects(runStackBump(options(root, { tag: "a tag" })), /is not a tag/);
  assert.equal(await readFile(join(root, "stacks", `${NEW_ID}.bump.md`), "utf8"), "an earlier report\n");

  const wrongId = await repository(t, `${JSON.stringify({ ...PREVIOUS, id: "other" }, null, 2)}\n`);
  await assert.rejects(runStackBump(options(wrongId)), /has id "other", not "splice-9\.9\.1"/);
  const invalid = await repository(t, `${JSON.stringify({ ...PREVIOUS, upstreamFiles: { "a/b": { sha256: "nope" } } })}\n`);
  await assert.rejects(runStackBump(options(invalid)), /is not a valid stack manifest/);
});

test("asks for --splice and --id when they cannot follow from the previous stack", async (t) => {
  const root = await repository(t, `${JSON.stringify({ ...PREVIOUS, id: "localnet-current", upstream: { ...PREVIOUS.upstream, tag: `v${OLD}` } }, null, 2)}\n`);
  await writeFile(join(root, "stacks", "localnet-current.json"), await readFile(join(root, "stacks", `${OLD_ID}.json`)));
  await assert.rejects(runStackBump(options(root, { from: "localnet-current" })), /Pass --splice/);
  await assert.rejects(runStackBump(options(root, { from: "localnet-current", splice: NEW })), /Pass --id/);
});
