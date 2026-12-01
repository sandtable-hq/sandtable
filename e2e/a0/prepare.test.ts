import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { buildStackManifest } from "@sandtable/testkit";
import { runChild, stepArgs } from "./child.ts";
import { baseEnv } from "./env.ts";
import { PRIVACY_DAR, readPrepared } from "./prepared.ts";
import { createRunFolder } from "./run-folder.ts";
import { cacheRootOf, findVerifiedUpstream, seedUpstream, upstreamCandidates } from "./upstream.ts";

const STEP = join(import.meta.dirname, "steps", "prepare.step.ts");
const COMPOSE = "services: {}\n";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const manifest = buildStackManifest({ id: "alpha", upstreamFiles: { "localnet/compose.yaml": { sha256: sha(COMPOSE) } } });

async function repository(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sandtable-a0-prepare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "stacks/alpha.json": JSON.stringify(manifest),
    "e2e/privacy/daml/Privacy.daml": "module Privacy where\n",
    // A verified copy where the M0 spike kept its files.
    ".workbench/cache/upstream/alpha/localnet/compose.yaml": COMPOSE,
    // A changed copy, which is not used.
    ".sandtable/cache/upstream/alpha/localnet/compose.yaml": "changed\n",
    // A fake dpm that writes the DAR it is asked for and says which SDK the daml.yaml names.
    "bin/dpm": '#!/bin/sh\nset -e\n[ "$1" = build ] && [ "$2" = -o ]\ngrep "^sdk-version" daml.yaml\nprintf "dar of %s" "$(pwd)" > "$3"\n',
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await chmod(join(root, "bin", "dpm"), 0o755);
  return root;
}

test("the verified copy of the upstream files is found by checksum, and copied into daemon folders that lack one", async (t) => {
  const root = await repository(t);
  const candidates = upstreamCandidates(root, ["lifecycle"]);
  assert.deepEqual(
    candidates.map((path) => path.slice(root.length + 1)),
    [".sandtable/cache/upstream", "lifecycle/.sandtable/cache/upstream", ".workbench/cache/upstream"],
  );
  const verified = await findVerifiedUpstream(manifest, candidates);
  assert.equal(verified, join(root, ".workbench", "cache", "upstream"), "the changed copy is passed over");
  const dirs = [join(root, "lifecycle"), join(root, "examples", "hello")];
  assert.deepEqual(await seedUpstream(manifest, verified ?? "", dirs), dirs);
  assert.equal(await readFile(join(cacheRootOf(dirs[0]!), "alpha", "localnet", "compose.yaml"), "utf8"), COMPOSE);
  assert.deepEqual(await seedUpstream(manifest, verified ?? "", dirs), [], "a folder with a copy is left alone");
  const worktree = join("/repo", ".claude", "worktrees", "x");
  assert.equal(upstreamCandidates(worktree, [])[1], join("/repo", ".sandtable", "cache", "upstream"), "an agent worktree also looks in the main checkout");
});

async function prepare(
  root: string,
  sdk: string,
): Promise<{ passed: boolean; tests: { name: string; status: string; detail: string | null }[]; runDir: string; log: string }> {
  const paths = await createRunFolder(root, "20261201-000000");
  const env = {
    ...baseEnv(process.env),
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
    SANDTABLE_QUAL_ROOT: root,
    SANDTABLE_QUAL_STACK: "alpha",
    SANDTABLE_A0_RUN_DIR: paths.dir,
    SANDTABLE_A0_DAML_SDK: sdk,
    SANDTABLE_A0_DAEMON_DIRS: ".sandtable/qualification/lifecycle",
  };
  const log = join(paths.logs, "prepare.log");
  const outcome = await runChild({ cwd: root, args: stepArgs([STEP]), env, logFile: log });
  assert.ok(outcome.result, outcome.output);
  return { passed: outcome.result.passed, tests: outcome.result.tests, runDir: paths.dir, log: await readFile(log, "utf8") };
}

test("prepare builds the privacy DAR with the SDK it is given, next to the daml.yaml its suite describes", async (t) => {
  const root = await repository(t);
  const result = await prepare(root, "9.2.0");
  assert.equal(result.passed, true, JSON.stringify(result.tests));
  const prepared = await readPrepared(result.runDir);
  assert.equal(prepared?.upstream, ".workbench/cache/upstream");
  assert.equal(prepared?.privacyDar?.path, `.sandtable/a0/20261201-000000/prepare/${PRIVACY_DAR}`);
  assert.equal(prepared?.privacyDar?.sdk, "9.2.0");
  const dar = await readFile(join(root, prepared?.privacyDar?.path ?? ""), "utf8");
  assert.equal(prepared?.privacyDar?.sha256, sha(dar));
  assert.match(await readFile(join(result.runDir, "prepare", "privacy", "daml.yaml"), "utf8"), /^sdk-version: 9\.2\.0$/m);
  assert.match(result.log, /sdk-version: 9\.2\.0/, "what dpm printed is in the log");
  assert.ok((await stat(join(root, ".sandtable", "qualification", "lifecycle", ".sandtable", "cache", "upstream", "alpha"))).isDirectory());
});

test("without an SDK, prepare says so and does not pass, and nothing is built", async (t) => {
  const root = await repository(t);
  const result = await prepare(root, "");
  assert.equal(result.passed, false);
  assert.deepEqual(
    result.tests.find((entry) => entry.status === "skipped"),
    {
      name: "the privacy suite's DAR is built with dpm",
      file: "prepare.step.ts",
      status: "skipped",
      durationMs: 0,
      detail: "no Daml SDK to build it with was chosen",
    },
  );
  const prepared = await readPrepared(result.runDir);
  assert.equal(prepared?.privacyDar, null);
  assert.equal(prepared?.privacyProblem, "no Daml SDK to build the privacy DAR with was chosen");
});
