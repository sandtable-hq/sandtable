import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { qualificationSuites, qualifyCommand } from "./suites.ts";

test("finds suite folders, capabilities first in the model's order, and skips the harness and the spike", async (t) => {
  const e2e = await mkdtemp(join(tmpdir(), "st-stack-bump-e2e-"));
  t.after(() => rm(e2e, { recursive: true, force: true }));
  const tree: Record<string, string[]> = {
    topology: ["topology.qual.ts"],
    ledger: ["ledger.qual.ts", "helper.ts"],
    lifecycle: ["lifecycle.qual.ts"],
    deploy: ["deploy.qual.ts"],
    harness: ["main.ts", "fake.qual.ts"],
    spike: ["e1.qual.ts"],
    notes: ["README.md"],
  };
  for (const [folder, files] of Object.entries(tree)) {
    await mkdir(join(e2e, folder));
    for (const file of files) await writeFile(join(e2e, folder, file), "");
  }
  await writeFile(join(e2e, "README.md"), "");
  const plan = await qualificationSuites(e2e);
  assert.deepEqual(plan.suites, [
    { name: "lifecycle", capability: true },
    { name: "ledger", capability: true },
    { name: "deploy", capability: false },
    { name: "topology", capability: false },
  ]);
  assert.deepEqual(plan.missing, ["recovery", "permissions", "privacy", "hosting", "multiSync", "traffic"]);
});

test("with no e2e folder there are no suites and every capability is missing", async () => {
  const plan = await qualificationSuites(join(tmpdir(), "st-stack-bump-no-such-folder"));
  assert.deepEqual(plan.suites, []);
  assert.equal(plan.missing.length, 8);
});

test("the command is the harness's", () => {
  assert.equal(qualifyCommand("lifecycle", "splice-9.9.2"), "npm run qualify -- lifecycle --stack splice-9.9.2");
});

test("this repository's suites are found", async () => {
  const plan = await qualificationSuites(join(import.meta.dirname, "..", "..", "..", "e2e"));
  assert.ok(plan.suites.some((suite) => suite.name === "lifecycle" && suite.capability));
  assert.ok(plan.suites.every((suite) => suite.name !== "harness" && suite.name !== "spike"));
});
