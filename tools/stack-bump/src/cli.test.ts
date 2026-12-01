import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parseCommandLine, UsageError } from "./cli.ts";

const MAIN = join(import.meta.dirname, "main.ts");

test("reads every option, with the repository as the default root", () => {
  const line = parseCommandLine(
    // prettier-ignore
    ["--from", "splice-9.9.1", "--to-tag", "9.9.2", "--id", "next", "--splice", "9.9.2", "--canton", "9.8.2", "--daml-sdk", "9.7.2",
      "--min-compose", "9.0.1", "--upstream-path", "deploy/compose", "--dry-run"],
    "/repo",
  );
  assert.deepEqual(line, {
    help: false,
    root: resolve("/repo"),
    from: "splice-9.9.1",
    tag: "9.9.2",
    id: "next",
    splice: "9.9.2",
    canton: "9.8.2",
    damlSdk: "9.7.2",
    minCompose: "9.0.1",
    upstreamPath: "deploy/compose",
    dryRun: true,
  });
  const minimal = parseCommandLine(["--from", "a", "--to-tag", "b", "--root", "other"], "/repo");
  assert.equal(minimal.root, resolve("other"));
  assert.equal(minimal.id, undefined);
  assert.equal(minimal.dryRun, false);
});

test("refuses missing, empty, unknown, and positional arguments", () => {
  const refused: [string[], RegExp][] = [
    [["--to-tag", "b"], /--from is required/],
    [["--from", "a"], /--to-tag is required/],
    [["--from", "a", "--to-tag", " "], /--to-tag is empty/],
    [["--from", "a", "--to-tag", "b", "--nope"], /Unknown option '--nope'/],
    [["--from", "a", "--to-tag", "b", "extra"], /positional/],
    [["--from", "a", "--to-tag", "b", "--upstream-path", "/abs"], /--upstream-path is a folder/],
    [["--from", "a", "--to-tag", "b", "--upstream-path", "a/../b"], /--upstream-path is a folder/],
  ];
  for (const [argv, message] of refused)
    assert.throws(
      () => parseCommandLine(argv, "/repo"),
      (error) => error instanceof UsageError && message.test(error.message),
    );
  assert.equal(parseCommandLine(["--help"], "/repo").help, true);
});

test("main prints the usage with exit code 2 on a bad command line, and 0 for --help, before any request", () => {
  const bad = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", MAIN, "--to-tag", "x"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^--from is required\n\nusage: /);
  const help = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", MAIN, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^usage: node tools\/stack-bump\/src\/main\.ts --from <stack-id> --to-tag <tag>/);
});

test("main fails with exit code 1 and writes nothing when the previous manifest is missing", () => {
  const result = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", MAIN, "--from", "no-such-stack", "--to-tag", "x", "--root", import.meta.dirname],
    {
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^stack-bump failed: there is no stack manifest .*no-such-stack\.json\n$/);
});
