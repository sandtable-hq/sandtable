import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { networkPaths, readDaemonInfo } from "@sandtable/store";
import { EXIT, buildTable, helpText, runCli, type CliIo, type DaemonProcess, type StartDaemonOptions } from "../src/index.ts";
// TODO(testkit): use packages/testkit's fixture daemon once it exists.
import { createDaemon, type Daemon } from "../../daemon/src/index.ts";
import { SPEC, harness, type Harness } from "../../../packages/services/test/fakes.ts";
import { createAppsModule } from "../../../features/apps/server/index.ts";
import type { Gateway } from "../../../features/apps/server/index.ts";
import { cliCommands as appsCommands, exampleChecks as appsChecks } from "../../../features/apps/shared/index.ts";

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

interface Run {
  code: number;
  out: string;
  err: string;
  started: number;
  stopped: number;
}

// `open` against an in-process daemon on the services' fakes, with the apps feature whose gateways
// only record their ports, so no port of this machine is taken.
async function open(h: Harness, argv: string[], options: { ask?: string } = {}): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  let started = 0;
  let stopped = 0;
  let finished: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (finished = resolve));
  const gateway = (port: number): Gateway => ({ port, listen: async () => undefined, close: async () => undefined });
  const io: CliIo = {
    cwd: h.dir,
    out: (text) => {
      out.push(text);
      // What open prints once it waits for Ctrl-C: the test presses it.
      if (text.startsWith("Sandtable runs until you press Ctrl-C")) finished();
    },
    err: (text) => err.push(text),
    fetch: (url, init) => fetch(url, init),
    features: [{ feature: "apps", commands: appsCommands }],
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs: 5,
    waitLimitMs: 10_000,
    daemonStartMs: 10_000,
    ...(options.ask === undefined ? {} : { ask: async () => options.ask ?? "" }),
    startDaemon: async (start: StartDaemonOptions): Promise<DaemonProcess> => {
      started++;
      const daemon: Daemon = createDaemon({
        root: start.root,
        layout: h.ctx.layout,
        kinds: h.ctx.kinds,
        driver: h.ctx.driver,
        nodes: h.ctx.nodes,
        tokens: h.ctx.tokens,
        stack: async () => h.ctx.stack,
        upstreamDir: () => "/upstream",
        webDist: null,
        token: start.token,
        modules: [createAppsModule({ gateway })],
        network: { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 },
        log: (line) => start.log(line),
      });
      // The child process would write its daemon file a moment later.
      setTimeout(() => void daemon.start(), 20);
      let ended: (code: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((resolve) => (ended = resolve));
      return {
        exited,
        stop: async () => {
          stopped++;
          await daemon.stop();
          ended(0);
        },
      };
    },
    untilInterrupted: () => done,
  };
  const code = await runCli(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n"), started, stopped };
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

test("open: starts Sandtable, shows the review, approves with --yes, brings the network up, prints every address, and stops on Ctrl-C", async () => {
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
});

test("open: no approval, no network; a changed example asks again; a broken one starts nothing", async () => {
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

test("open and check are listed first in help, and no feature may take their names", () => {
  const help = helpText(buildTable([]));
  assert.match(help, /Examples, without a daemon to start first\n {2}open <folder> +Open an example/);
  assert.match(help, / {2}check \[folder\] +Check an example without a daemon/);
  assert.throws(
    () => buildTable([{ feature: "check", commands: [{ name: "check", summary: "x", route: { method: "GET", path: "/api/check" }, arguments: [] }] }]),
    /already taken/,
  );
});
