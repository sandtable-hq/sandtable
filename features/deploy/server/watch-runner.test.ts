import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { temporaryDir } from "./testing.ts";
import { cleanOutput, errorLine, findDpm, runDpmBuild } from "./watch-runner.ts";

const unix = process.platform !== "win32";

async function script(dir: string, name: string, body: string, mode = 0o755): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, mode);
  return file;
}

test("dpm is found on PATH first, then in ~/.dpm/bin, and a file that cannot run is passed over", { skip: !unix }, async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  await script(join(dir, "empty"), "dpm", "exit 0", 0o644);
  await script(bin, "dpm", "exit 0");
  await script(join(home, ".dpm", "bin"), "dpm", "exit 0");

  assert.deepEqual(await findDpm({ path: [join(dir, "empty"), bin].join(":"), home }), { path: join(bin, "dpm"), from: "PATH" });
  assert.deepEqual(await findDpm({ path: join(dir, "empty"), home }), { path: join(home, ".dpm", "bin", "dpm"), from: "home" });
  assert.equal(await findDpm({ path: "", home: join(dir, "nobody") }), null);
  assert.equal(await findDpm({ path: undefined, home: join(dir, "nobody") }), null);
});

test("a build runs dpm build -o <output> in the project's folder and keeps its output", { skip: !unix }, async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const project = join(dir, "project");
  await mkdir(project);
  const dpm = await script(join(dir, "bin"), "dpm", 'echo "args: $*"\necho "in: $(pwd)"\necho "warning" >&2\nprintf "PK" > "$3"');
  const output = join(dir, "out.dar");
  const result = await runDpmBuild({ dpm, dir: project, output, signal: new AbortController().signal, timeoutMs: 10_000 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.error, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.match(result.output, new RegExp(`args: build -o ${output.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(result.output, /in: .*project/);
  assert.match(result.output, /warning/);
  assert.equal(await readFile(output, "utf8"), "PK");
});

test("a failed, stopped, timed-out, or missing dpm says so", { skip: !unix }, async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const failing = await script(join(dir, "a"), "dpm", 'echo "src/Main.daml:3:1: error:" >&2\necho "    parse error" >&2\nexit 1');
  const failed = await runDpmBuild({ dpm: failing, dir, output: join(dir, "x.dar"), signal: new AbortController().signal, timeoutMs: 10_000 });
  assert.equal(failed.exitCode, 1);
  assert.match(failed.output, /parse error/);

  // dpm that starts a process of its own, as dpm starts the compiler: stopping the build stops both.
  const slow = await script(join(dir, "b"), "dpm", "sleep 30\necho done");
  const controller = new AbortController();
  const begun = Date.now();
  const stopping = runDpmBuild({ dpm: slow, dir, output: join(dir, "x.dar"), signal: controller.signal, timeoutMs: 10_000 });
  setTimeout(() => controller.abort(), 50);
  const stopped = await stopping;
  assert.equal(stopped.aborted, true);
  assert.notEqual(stopped.exitCode, 0);
  assert.doesNotMatch(stopped.output, /done/);

  const late = await runDpmBuild({ dpm: slow, dir, output: join(dir, "x.dar"), signal: new AbortController().signal, timeoutMs: 50 });
  assert.equal(late.timedOut, true);
  // Neither waited for the sleep: the process group was stopped.
  assert.ok(Date.now() - begun < 10_000, `stopping took ${Date.now() - begun} ms`);

  const missing = await runDpmBuild({ dpm: join(dir, "no-such-dpm"), dir, output: join(dir, "x.dar"), signal: new AbortController().signal, timeoutMs: 1000 });
  assert.match(missing.error ?? "", /ENOENT/);
});

test("dpm's output loses its terminal colors and keeps its end, and the error line is found", () => {
  const raw =
    "Running single package build of sandtable-hello as no multi-package.yaml was found.\r\n\r\n\r\n\r\nCompiling sandtable-hello to a DAR.\nFile:     src/Hello.daml\nMessage: \n\u001b[0;91msrc/Hello.daml:57:1: error:\n    parse error (possibly incorrect indentation or mismatched brackets)\u001b[0m\nERROR: Creation of DAR file failed.";
  const clean = cleanOutput(raw);
  assert.ok(!clean.includes("\u001b"));
  assert.doesNotMatch(clean, /\n\n\n/);
  assert.equal(errorLine(clean), "src/Hello.daml:57:1: error: parse error (possibly incorrect indentation or mismatched brackets)");
  assert.equal(errorLine("ERROR: Creation of DAR file failed."), "ERROR: Creation of DAR file failed.");
  assert.equal(errorLine("all fine"), null);
  const long = cleanOutput(`${"x".repeat(100)}\nline two\nthe end`, 20);
  assert.equal(long, "… (earlier output left out)\nline two\nthe end");
});
