import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { networkPaths, readDaemonInfo } from "@sandtable/store";
import { EXIT, buildTable, helpText, runCli, type CliIo } from "../src/index.ts";
import { SPEC, harness, type Harness } from "../../../packages/services/test/fakes.ts";
import { cliCommands as appsCommands, exampleChecks as appsChecks } from "../../../features/apps/shared/index.ts";
import { open } from "./opening.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const EXAMPLE = {
  ...SPEC,
  seed: {
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
    users: [
      { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "alice" },
      { id: "bob-app", on: "bank-b", rights: [{ actAs: "bob" }], primaryParty: "bob" },
    ],
  },
  apps: [{ id: "hello", title: "Hello, Canton", ui: { dir: "ui" }, on: ["bank-a", "bank-b"], users: ["alice-app", "bob-app"] }],
  guide: "GUIDE.md",
};

async function example(spec: unknown = EXAMPLE): Promise<Harness> {
  const h = await harness(spec);
  cleanups.push(() => h.cleanup());
  await mkdir(join(h.dir, "ui"));
  await writeFile(join(h.dir, "ui", "index.html"), "<!doctype html><title>Hello</title>");
  await writeFile(join(h.dir, "GUIDE.md"), "# Hello\n");
  return h;
}

test("check: a valid example with every file in place", async () => {
  const h = await example();
  const out: string[] = [];
  const err: string[] = [];
  const io = { cwd: h.dir, out: (text: string) => out.push(text), err: (text: string) => err.push(text) } as unknown as CliIo;
  assert.equal(
    await runCli(["check"], { ...io, fetch: () => Promise.reject(new Error("no daemon")), features: [], sleep: async () => undefined }),
    EXIT.ok,
    err.join("\n"),
  );
  assert.match(out.join("\n"), /is ready to open: 3 units, 0 DARs, 1 app, guide GUIDE.md. Every file it names is there/);
});

test("check: the guide's sandtable: links that lead nowhere are warnings, which do not stop the example", async () => {
  const h = await example();
  await writeFile(
    join(h.dir, "GUIDE.md"),
    "# Hello\n\n## 1. Issue\n\n[ok](sandtable:/ledger/units/bank-a/updates/latest?since=step) [bad](sandtable:/nowhere) [app](sandtable:app/other)\n",
  );
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(["check", h.dir], {
    cwd: "/",
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("no daemon")),
    features: [{ feature: "apps", commands: appsCommands, exampleChecks: appsChecks }],
    sleep: async () => undefined,
  });
  assert.equal(code, EXIT.ok);
  assert.match(out.join("\n"), /is ready to open/);
  const said = err.join("\n");
  assert.match(said, /2 warnings, which do not stop it from opening:/);
  assert.match(said, /sandtable.json guide "1. Issue": sandtable:\/nowhere: no Sandtable screen is at \/nowhere/);
  assert.match(said, /sandtable.json guide "1. Issue": sandtable:app\/other: the spec has no app other. Its apps: hello/);
});

test("check: every problem with its path, the spec's rules first, then the files it names", async () => {
  const h = await example();
  const run = async (argv: string[]): Promise<{ code: number; err: string }> => {
    const err: string[] = [];
    const code = await runCli(argv, {
      cwd: "/",
      out: () => undefined,
      err: (text) => err.push(text),
      fetch: () => Promise.reject(new Error("no daemon")),
      features: [],
      sleep: async () => undefined,
    });
    return { code, err: err.join("\n") };
  };
  await writeFile(join(h.dir, "sandtable.json"), JSON.stringify({ ...EXAMPLE, apps: [{ ...EXAMPLE.apps[0], users: ["alice-app", "carol-app"] }] }));
  const invalid = await run(["check", h.dir]);
  assert.equal(invalid.code, 1);
  assert.match(invalid.err, /sandtable.json apps.0.users.1: "carol-app" is not seeded \(seed.users\) on any of the app's units: bank-a, bank-b/);

  await writeFile(
    join(h.dir, "sandtable.json"),
    JSON.stringify({ ...EXAMPLE, seed: { ...EXAMPLE.seed, dars: [{ path: "./dars/missing.dar", on: ["bank-a"] }] }, guide: "NOPE.md" }),
  );
  await writeFile(join(h.dir, "ui", "index.html"), "x");
  await mkdir(join(h.dir, "empty"));
  const missing = await run(["check", join(h.dir, "sandtable.json")]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /has 2 problems/);
  assert.match(missing.err, /sandtable.json seed.dars.0.path: .\/dars\/missing.dar does not exist/);
  assert.match(missing.err, /sandtable.json guide: NOPE.md does not exist/);
  assert.equal((await run(["check", join(h.dir, "nowhere")])).code, 1);
  assert.equal((await run(["check", "a", "b"])).code, EXIT.usage);
});

test(
  "open: starts Sandtable, shows the review, approves with --yes, brings the network up, prints every address, and stops on Ctrl-C",
  { timeout: 120_000 },
  async () => {
    const h = await example();
    const opened = await open(h, ["open", h.dir, "--yes"]);
    assert.equal(opened.code, EXIT.ok, `${opened.out}\n${opened.err}`);
    assert.equal(opened.started, 1);
    assert.match(opened.out, /Starting Sandtable for network demo/);
    assert.match(opened.out, /Units\n {2}global {2}super validator\n {2}bank-a {2}validator/);
    assert.match(opened.out, /Apps\n {2}hello \(Hello, Canton\) {2}UI ui: 1 file, \d+ B\n {4}reaches bank-a, bank-b; acts as alice-app, bob-app/);
    assert.match(opened.out, /Users\n {2}alice-app on bank-a: act as alice/);
    assert.match(opened.out, /Fingerprint: [0-9a-f]{64}/);
    assert.match(opened.out, /Approved\./);
    // The plan says what it interrupts before it is approved.
    assert.ok(opened.out.indexOf("This interrupts or loses") < opened.out.indexOf("is done."));
    assert.match(opened.out, /Sandtable: http:\/\/127\.0\.0\.1:\d+\/#token=/);
    assert.match(opened.out, /Hello, Canton: http:\/\/127\.0\.0\.1:20300\/ \(serving\)/);
    assert.equal(opened.stopped, 1, "Ctrl-C stopped the daemon");
    assert.equal(await readDaemonInfo(networkPaths(h.dir, "demo").daemon), null);
    const trust = join(h.dir, ".sandtable", "demo", "trust.json");
    assert.equal((await stat(trust)).mode & 0o777, 0o600);
    assert.match(await readFile(join(h.dir, "sandtable.lock.json"), "utf8"), /"hello": \{\s+"port": 20300/);

    // Opened again, unchanged: no question, nothing to do.
    const again = await open(h, ["open", h.dir]);
    assert.equal(again.code, EXIT.ok, again.err);
    assert.match(again.out, /You approved this example on .*, and it has not changed since/);
    assert.match(again.out, /Nothing to do: the network already matches the spec/);
  },
);

test("open: prints Sandtable's address before the review, and says when the web UI build is stale", { timeout: 120_000 }, async () => {
  const h = await example();
  const opened = await open(h, ["open", h.dir], { ask: "n", webBuildWarning: async () => "The web UI in apps/web/dist was built earlier" });
  assert.match(opened.err, /The web UI in apps\/web\/dist was built earlier/);
  assert.ok(opened.out.indexOf("Sandtable is at http://127.0.0.1:") < opened.out.indexOf("Fingerprint:"), "the address comes before the review");
  const fresh = await open(h, ["open", h.dir], { ask: "n", webBuildWarning: async () => null });
  assert.doesNotMatch(fresh.err, /web UI/);
});

test("open: a failure once the daemon has started stops it again", { timeout: 120_000 }, async () => {
  const h = await example();
  const failed = await open(h, ["open", h.dir, "--yes"], {
    untilInterrupted: () => {
      throw new Error("Cannot access 'interrupted' before initialization");
    },
  });
  assert.equal(failed.started, 1);
  assert.notEqual(failed.code, EXIT.ok);
  assert.match(failed.err, /Cannot access 'interrupted' before initialization/);
  assert.equal(failed.stopped, 1, "the daemon it started is stopped");
});

test("open: no approval, no network; a changed example asks again; a broken one starts nothing", { timeout: 120_000 }, async () => {
  const h = await example();
  const declined = await open(h, ["open", h.dir], { ask: "n" });
  assert.equal(declined.code, EXIT.waiting);
  assert.match(declined.out, /Approving lets its apps be served/);
  assert.match(declined.out, /Nothing was approved\./);
  assert.equal(declined.stopped, 1, "nothing of the example keeps running");
  assert.equal(h.world.restarts, 0, "no plan ran");

  const unasked = await open(h, ["open", h.dir]);
  assert.equal(unasked.code, EXIT.waiting);
  assert.match(unasked.out, /give --yes to approve without being asked/);

  assert.equal((await open(h, ["open", h.dir], { ask: "y" })).code, EXIT.ok);
  await writeFile(join(h.dir, "ui", "app.js"), "console.log(1)");
  const changed = await open(h, ["open", h.dir], { ask: "y" });
  assert.equal(changed.code, EXIT.ok, changed.err);
  assert.match(changed.out, /It changed since you approved it: UI file ui\/app.js\./);

  await writeFile(join(h.dir, "sandtable.json"), JSON.stringify({ ...EXAMPLE, guide: "MISSING.md" }));
  const broken = await open(h, ["open", h.dir, "--yes"]);
  assert.equal(broken.code, 1);
  assert.equal(broken.started, 0);
  assert.match(broken.err, /sandtable.json guide: MISSING.md does not exist\nNothing was started\./);
  assert.equal((await open(h, ["open"])).code, EXIT.usage);
});

test("open, check, and examples are listed first in help, and no feature may take their names", () => {
  const help = helpText(buildTable([]));
  assert.match(help, /Examples and the daemon, with no daemon to call first\n {2}open \[source\] +Open an example: a folder where it is, a git URL cloned/);
  assert.match(help, / {2}check \[folder\] +Check an example without a daemon/);
  assert.match(help, / {2}examples +List your recent examples/);
  assert.match(help, /--into <folder> +open: clone or download/);
  assert.throws(
    () => buildTable([{ feature: "check", commands: [{ name: "check", summary: "x", route: { method: "GET", path: "/api/check" }, arguments: [] }] }]),
    /already taken/,
  );
});

test("daemon passes every argument through to the daemon and ends with its exit code", async () => {
  const given: string[][] = [];
  const code = await runCli(["daemon", "--root", "/p/net", "--offline", "--port", "0"], {
    cwd: "/p",
    out: () => undefined,
    err: () => undefined,
    fetch: async () => new Response(null, { status: 500 }),
    features: [],
    sleep: async () => undefined,
    runDaemon: async (args) => {
      given.push(args);
      return 3;
    },
  });
  assert.equal(code, 3);
  assert.deepEqual(given, [["--root", "/p/net", "--offline", "--port", "0"]]);
  const errors: string[] = [];
  const missing = await runCli(["daemon"], {
    cwd: "/p",
    out: () => undefined,
    err: (text) => errors.push(text),
    fetch: async () => new Response(null, { status: 500 }),
    features: [],
    sleep: async () => undefined,
  });
  assert.equal(missing, 1);
  assert.match(errors.join("\n"), /cannot start the daemon here/);
});
