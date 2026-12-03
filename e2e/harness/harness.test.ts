import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { buildStackManifest } from "@sandtable/testkit";
import { DEFAULT_DAEMON_COMMAND, QUAL_ENV, qualificationContext } from "./context.ts";
import { hostContainer, killContainer, restartDocker, squatPort, freePort } from "./faults.ts";
import { qualificationPath, recordQualification, resolveStack, toolVersions } from "./record.ts";
import { runSuite, suiteFiles, verdict } from "./run.ts";

const repo = join(import.meta.dirname, "..", "..");

async function tree(t: TestContext, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sandtable-harness-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const PASSING = 'import { test } from "node:test";\ntest("one", () => {});\ntest("two", async () => {});\n';
const SKIPPING = 'import { test } from "node:test";\ntest("runs", () => {});\ntest("needs docker", { skip: "no docker" }, () => {});\n';
const FAILING = 'import { test } from "node:test";\ntest("breaks", () => { throw new Error("boom"); });\n';
const manifest = (id: string): string => JSON.stringify(buildStackManifest({ id }), null, 2);

test("a suite passes only when tests ran and none failed, was skipped, or was left todo", async (t) => {
  const root = await tree(t, {
    "e2e/good/a.qual.ts": PASSING,
    "e2e/good/b.qual.ts": PASSING,
    "e2e/good/notes.ts": "",
    "e2e/skips/a.qual.ts": SKIPPING,
    "e2e/bad/a.qual.ts": FAILING,
  });
  const files = await suiteFiles(join(root, "e2e"), "good");
  assert.deepEqual(
    files.map((file) => file.slice(root.length + 1)),
    ["e2e/good/a.qual.ts", "e2e/good/b.qual.ts"],
  );
  const good = await runSuite(files);
  assert.equal(good.passed, true);
  assert.deepEqual(
    good.tests.map((outcome) => `${outcome.file} ${outcome.name} ${outcome.status}`),
    ["a.qual.ts one passed", "a.qual.ts two passed", "b.qual.ts one passed", "b.qual.ts two passed"],
  );

  const skips = await runSuite(await suiteFiles(join(root, "e2e"), "skips"));
  assert.equal(skips.passed, false);
  assert.deepEqual(
    skips.tests.map((outcome) => [outcome.status, outcome.detail]),
    [
      ["passed", null],
      ["skipped", "no docker"],
    ],
  );
  const bad = await runSuite(await suiteFiles(join(root, "e2e"), "bad"));
  assert.equal(bad.passed, false);
  assert.equal(bad.tests[0]?.detail, "boom");
  assert.equal(verdict({ tests: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 }), false);

  await assert.rejects(suiteFiles(join(root, "e2e"), "missing"), /no suite folder/);
  await assert.rejects(suiteFiles(join(root, "e2e"), "spike"), /not a suite/);
  await assert.rejects(suiteFiles(join(root, "e2e"), "../etc"), /not a suite/);
});

test("the stack is the one named, or the only manifest", async (t) => {
  const one = await tree(t, { "stacks/alpha.json": manifest("alpha"), "stacks/alpha.qualification.json": "{}", "stacks/README.md": "" });
  assert.equal(await resolveStack(one), "alpha");
  const two = await tree(t, { "stacks/alpha.json": manifest("alpha"), "stacks/beta.json": manifest("beta") });
  await assert.rejects(resolveStack(two), /--stack. Stacks: alpha, beta/);
  assert.equal(await resolveStack(two, "beta"), "beta");
  await assert.rejects(resolveStack(two, "gamma"), /no stack manifest/);
  // The repository's own stacks/ has exactly one manifest today.
  assert.match(await resolveStack(repo), /\S/);
});

test("results are recorded per capability, keeping the others", async (t) => {
  const root = await tree(t, {});
  const path = qualificationPath(root, "alpha");
  const result = { passed: true, at: "2026-11-30T12:00:00.000Z", tools: { node: "22.18.0" }, report: ".sandtable/qualification/reports/x.json" };
  await recordQualification(path, "alpha", "lifecycle", result);
  await recordQualification(path, "alpha", "recovery", { ...result, passed: false });
  const written = JSON.parse(await readFile(path, "utf8")) as { stack: string; results: Record<string, { passed: boolean }> };
  assert.equal(written.stack, "alpha");
  assert.deepEqual(
    Object.entries(written.results).map(([capability, entry]) => `${capability} ${entry.passed}`),
    ["lifecycle true", "recovery false"],
  );
  await assert.rejects(recordQualification(path, "beta", "lifecycle", result), /is for stack alpha/);
  await writeFile(path, "{ broken");
  await assert.rejects(recordQualification(path, "alpha", "lifecycle", result), SyntaxError);
  assert.deepEqual(
    (await readdir(root, { recursive: true })).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("tool versions are read, and unknown when they cannot be", async () => {
  const versions = await toolVersions(repo, async (command, args) => {
    if (args[0] === "version") return "29.7.2\n";
    throw new Error(`${command} not found`);
  });
  assert.equal(versions.docker, "29.7.2");
  assert.equal(versions.compose, "unknown");
  assert.equal(versions.node, process.versions.node);
  assert.equal(versions.sandtable, (JSON.parse(await readFile(join(repo, "package.json"), "utf8")) as { version: string }).version);
});

test("suites read their context from the environment", () => {
  assert.throws(() => qualificationContext("lifecycle", {}), /SANDTABLE_QUAL_STACK is not set/);
  const context = qualificationContext("lifecycle", {
    [QUAL_ENV.stack]: "alpha",
    [QUAL_ENV.root]: "/r",
    [QUAL_ENV.daemon]: " node  daemon.ts --x ",
    [QUAL_ENV.keep]: "1",
  });
  assert.deepEqual(context, {
    root: "/r",
    stack: "alpha",
    workdir: "/r/.sandtable/qualification/lifecycle",
    keep: true,
    daemonCommand: ["node", "daemon.ts", "--x"],
    dockerRestartCommand: null,
    tenValidators: false,
  });
  assert.deepEqual(qualificationContext("x", { [QUAL_ENV.stack]: "a" }).daemonCommand, DEFAULT_DAEMON_COMMAND);
});

test("faults: host containers, kills and restarts through the runner, and a squatted port", async () => {
  assert.equal(hostContainer("qual-life", "canton"), "st-qual-life-canton");
  const ran: string[] = [];
  const runner = async (command: string, args: string[]): Promise<string> => {
    ran.push([command, ...args].join(" "));
    return "";
  };
  await killContainer("st-qual-life-canton", runner);
  await restartDocker("osascript -e 'quit app \"Docker\"'", runner);
  assert.deepEqual(ran, ["docker kill st-qual-life-canton", "sh -c osascript -e 'quit app \"Docker\"'"]);
  const port = await freePort();
  const squatter = await squatPort(port);
  await assert.rejects(squatPort(port), /EADDRINUSE/);
  await squatter.close();
  await (await squatPort(port)).close();
});

test("npm run qualify runs a suite, writes a report, and records the result", async (t) => {
  const root = await tree(t, {
    "package.json": JSON.stringify({ name: "x", version: "1.2.3" }),
    "stacks/alpha.json": manifest("alpha"),
    "e2e/lifecycle/a.qual.ts": PASSING,
    "e2e/recovery/a.qual.ts": SKIPPING,
    "e2e/smoke/a.qual.ts": PASSING,
    // A docker on PATH that only answers version questions, so no real Docker is asked.
    "bin/docker": '#!/bin/sh\nif [ "$1" = "version" ]; then echo 29.7.2; else echo 5.3.1; fi\n',
  });
  await chmod(join(root, "bin", "docker"), 0o755);
  const qualify = (args: string[]): Promise<{ code: number; stdout: string }> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", join(repo, "e2e", "harness", "main.ts"), "--root", root, ...args],
        { env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}` } },
        (error, stdout) => resolve({ code: error ? Number(error.code ?? 1) : 0, stdout }),
      );
    });

  const passing = await qualify(["lifecycle", "smoke"]);
  assert.equal(passing.code, 0, passing.stdout);
  assert.match(passing.stdout, /lifecycle: passed/);
  const record = JSON.parse(await readFile(join(root, "stacks", "alpha.qualification.json"), "utf8")) as {
    results: Record<string, { passed: boolean; tools: Record<string, string>; report: string }>;
  };
  assert.deepEqual(Object.keys(record.results), ["lifecycle"], "smoke is not a capability, so it is not recorded");
  assert.deepEqual(record.results.lifecycle?.tools, { node: process.versions.node, docker: "29.7.2", compose: "5.3.1", sandtable: "1.2.3" });
  const report = JSON.parse(await readFile(join(root, record.results.lifecycle!.report), "utf8")) as { passed: boolean; tests: unknown[] };
  assert.equal(report.passed, true);
  assert.equal(report.tests.length, 2);

  const skipping = await qualify(["recovery", "--no-record"]);
  assert.equal(skipping.code, 1);
  assert.match(skipping.stdout, /recovery: not passed \(1 passed, 0 failed, 1 skipped/);
  assert.deepEqual(Object.keys((JSON.parse(await readFile(join(root, "stacks", "alpha.qualification.json"), "utf8")) as { results: object }).results), [
    "lifecycle",
  ]);
  assert.equal((await qualify([])).code, 2);
});
