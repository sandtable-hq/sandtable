// The prepare step of `npm run a0`, run with node:test in the step's child process like any suite, so
// its result and log look the same. It writes what later steps need into <run folder>/prepare/:
//
//   1. a verified copy of the stack's upstream files: one already cached, or fetched once from the
//      stack's release tag (under 1 MB) into .sandtable/cache/upstream;
//   2. a copy of them in each daemon folder the run uses, so those daemons fetch nothing;
//   3. the privacy suite's DAR, built from e2e/privacy/daml with dpm in the run folder, next to the
//      daml.yaml that suite's header describes, with the SDK the runner was told to use
//      (SANDTABLE_A0_DAML_SDK: the stack's when dpm has it, otherwise the newest installed one if the
//      maintainer said yes). Without one the test is skipped, so prepare does not pass.
//
// Assumes: `dpm build` with an SDK that is installed downloads nothing. The runner only names an SDK
// dpm lists as installed.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { ensureStackFiles } from "@sandtable/runtime";
import { qualificationContext } from "../../harness/context.ts";
import { PRIVACY_DAR, privacyDamlYaml, readPrepared, writePrepared } from "../prepared.ts";
import { cacheRootOf, findVerifiedUpstream, seedUpstream, upstreamCandidates } from "../upstream.ts";

const ctx = qualificationContext("a0-prepare");
const runDir = process.env["SANDTABLE_A0_RUN_DIR"] ?? "";
const sdk = process.env["SANDTABLE_A0_DAML_SDK"]?.trim() ?? "";
const daemonDirs = (process.env["SANDTABLE_A0_DAEMON_DIRS"] ?? "")
  .split(",")
  .filter((dir) => dir !== "")
  .map((dir) => join(ctx.root, dir));

let manifest: StackManifest;
let upstream: string | null = null;

const rel = (path: string): string => relative(ctx.root, path) || ".";

test("the stack's upstream files are cached and verified", async (t: TestContext) => {
  assert.ok(runDir !== "", "SANDTABLE_A0_RUN_DIR is not set: run this through npm run a0");
  manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(ctx.root, "stacks", `${ctx.stack}.json`), "utf8")));
  upstream = await findVerifiedUpstream(manifest, upstreamCandidates(ctx.root, daemonDirs.map(rel)));
  if (upstream === null) {
    const result = await ensureStackFiles(manifest, cacheRootOf(ctx.root));
    t.diagnostic(`fetched ${result.fetched.length + result.replaced.length} upstream files into ${rel(result.dir)}`);
    upstream = cacheRootOf(ctx.root);
  } else {
    t.diagnostic(`a verified copy is in ${rel(upstream)}`);
  }
  await writePrepared(runDir, { upstream: rel(upstream) });
});

test("each daemon folder of the run has a copy of them", async (t: TestContext) => {
  assert.ok(upstream !== null, "no verified copy to copy from");
  const seeded = await seedUpstream(manifest, upstream, daemonDirs);
  t.diagnostic(seeded.length === 0 ? "every daemon folder had a copy" : `copied into ${seeded.map(rel).join(", ")}`);
});

test("the privacy suite's DAR is built with dpm", { skip: sdk === "" ? "no Daml SDK to build it with was chosen" : false }, async (t: TestContext) => {
  const dir = join(runDir, "prepare", "privacy");
  const dar = join(runDir, "prepare", PRIVACY_DAR);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await copyFile(join(ctx.root, "e2e", "privacy", "daml", "Privacy.daml"), join(dir, "Privacy.daml"));
  await writeFile(join(dir, "daml.yaml"), privacyDamlYaml(sdk));
  try {
    const output = await new Promise<string>((resolve, reject) => {
      execFile("dpm", ["build", "-o", dar], { cwd: dir, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
        error ? reject(new Error(`dpm build failed: ${stderr || error.message}`)) : resolve(`${stdout}${stderr}`),
      );
    });
    for (const line of output.split("\n").filter((entry) => entry.trim() !== "")) t.diagnostic(line);
    const bytes = await readFile(dar);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    t.diagnostic(`built ${rel(dar)} with Daml SDK ${sdk}, sha256 ${sha256}`);
    await writePrepared(runDir, { privacyDar: { path: rel(dar), sdk, sha256 }, privacyProblem: null });
  } catch (error) {
    await writePrepared(runDir, { privacyDar: null, privacyProblem: error instanceof Error ? error.message : String(error) });
    throw error;
  }
});

test("what prepare leaves is written down", async () => {
  const prepared = await readPrepared(runDir);
  assert.ok(prepared?.upstream, "prepare.json names the upstream files");
  if (sdk === "") await writePrepared(runDir, { privacyDar: null, privacyProblem: "no Daml SDK to build the privacy DAR with was chosen" });
});
