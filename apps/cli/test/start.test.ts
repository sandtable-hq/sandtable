import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { networkPaths, readDaemonInfo } from "@sandtable/store";
import type { NetworkSnapshot } from "@sandtable/model";
import { EXIT, buildTable, helpText, runCli, stillRunning, type CliIo, type DaemonClient } from "../src/index.ts";
import { SPEC, harness, onDisk, type Harness } from "../../../packages/services/test/fakes.ts";
import { start } from "./starting.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const PROJECT = {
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
};

async function project(spec: unknown = PROJECT): Promise<Harness> {
  const h = await harness(spec);
  cleanups.push(() => h.cleanup());
  return h;
}

test("check: a valid project with every file in place", async () => {
  const h = await project();
  const out: string[] = [];
  const err: string[] = [];
  const io = { cwd: h.dir, out: (text: string) => out.push(text), err: (text: string) => err.push(text) } as unknown as CliIo;
  assert.equal(
    await runCli(["check"], { ...io, fetch: () => Promise.reject(new Error("no daemon")), features: [], sleep: async () => undefined }),
    EXIT.ok,
    err.join("\n"),
  );
  assert.match(out.join("\n"), /is ready to start: an SV and 2 validators, 2 parties, 2 users, 0 DARs. Every file it names is there/);
});

test("check: every problem with its path, the spec's rules first, then the files it names", async () => {
  const h = await project();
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
  await writeFile(
    join(h.dir, "sandtable.json"),
    JSON.stringify(onDisk({ ...PROJECT, seed: { ...PROJECT.seed, users: [{ id: "carol-app", on: "bank-a", rights: [{ actAs: "carol" }] }] } })),
  );
  const invalid = await run(["check", h.dir]);
  assert.equal(invalid.code, 1);
  assert.match(invalid.err, /sandtable.json seed.users.0.rights.0: no party of this file has the alias "carol"/);

  await writeFile(
    join(h.dir, "sandtable.json"),
    JSON.stringify(onDisk({ ...PROJECT, seed: { ...PROJECT.seed, dars: [{ path: "./dars/missing.dar", on: ["bank-a"] }] } })),
  );
  await mkdir(join(h.dir, "dars"));
  const missing = await run(["check", join(h.dir, "sandtable.json")]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /has 1 problem/);
  assert.match(missing.err, /sandtable.json seed.dars.0.path: .\/dars\/missing.dar does not exist/);
  assert.equal((await run(["check", join(h.dir, "nowhere")])).code, 1);
  assert.equal((await run(["check", "a", "b"])).code, EXIT.usage);
});

test("check: a v2 network, with an app spec by path and one by URL that it downloads and checks first", async () => {
  const h = await project();
  const dex = `${JSON.stringify({ apiVersion: "sandtable-app/v1", app: "dex", synchronizer: "global", validators: [{ id: "dex" }] }, null, 2)}\n`;
  const sha = createHash("sha256").update(dex, "utf8").digest("hex");
  const url = "https://example.com/dex/sandtable.app.json";
  const network = {
    apiVersion: "sandtable/v2",
    name: "tokens",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: "registry/sandtable.app.json" }, { url, sha256: sha }],
    validators: [{ id: "wallet" }],
  };
  await mkdir(join(h.dir, "registry"));
  await writeFile(
    join(h.dir, "registry", "sandtable.app.json"),
    JSON.stringify({ apiVersion: "sandtable-app/v1", app: "registry", synchronizer: "global", validators: [{ id: "registry" }] }),
  );
  await writeFile(join(h.dir, "sandtable.json"), JSON.stringify(network));
  const home = await mkdtemp(join(tmpdir(), "st-cli-home-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const run = async (served: string): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["check", h.dir], {
      cwd: "/",
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      fetch: async (asked) => (asked === url ? new Response(served) : new Response("not found", { status: 404 })),
      features: [],
      sleep: async () => undefined,
      home,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  const tampered = await run(dex.replace("dex", "other"));
  assert.equal(tampered.code, 1);
  assert.match(tampered.err, new RegExp(`sandtable.json apps.1.sha256: .*but the spec says ${sha}`));

  const ok = await run(dex);
  assert.equal(ok.code, EXIT.ok, ok.err);
  assert.match(ok.out, /is ready to start: 2 apps \(registry, dex\), an SV and 3 validators, 0 parties, 0 users, 0 DARs/);

  // A rule across files names the file the problem is in.
  await writeFile(join(h.dir, "sandtable.json"), JSON.stringify({ ...network, validators: [{ id: "registry" }] }));
  const clash = await run(dex);
  assert.equal(clash.code, 1);
  assert.match(clash.err, /registry\/sandtable.app.json validators.0.id: validator id "registry" is also declared in sandtable.json/);
});

test("check: a DAR an app spec lists is relative to that app spec, and its problem names the file, the path as written, and where Sandtable looked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-cli-dars-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const app = (id: string, path: string) => ({
    apiVersion: "sandtable-app/v1",
    app: id,
    synchronizer: "global",
    validators: [{ id }],
    seed: { dars: [{ path, on: [id] }] },
  });
  await mkdir(join(dir, "network"));
  await mkdir(join(dir, "registry"));
  await mkdir(join(dir, "wallet", "spec"), { recursive: true });
  await writeFile(
    join(dir, "network", "sandtable.json"),
    JSON.stringify({
      apiVersion: "sandtable/v2",
      name: "tokens",
      stack: "splice-0.10.3",
      synchronizer: { id: "global" },
      apps: [{ path: "../registry/sandtable.app.json" }, { path: "../wallet/spec/sandtable.app.json" }],
    }),
  );
  // One DAR, written by each app spec relative to itself.
  await writeFile(join(dir, "registry", "sandtable.app.json"), JSON.stringify(app("registry", "../dars/app.dar")));
  await writeFile(join(dir, "wallet", "spec", "sandtable.app.json"), JSON.stringify(app("wallet", "../../dars/app.dar")));
  const run = async (): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["check", join(dir, "network")], {
      cwd: "/",
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      fetch: async () => new Response("not found", { status: 404 }),
      features: [],
      sleep: async () => undefined,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const missing = await run();
  assert.equal(missing.code, 1);
  assert.ok(
    missing.err.includes(
      `../registry/sandtable.app.json: ../dars/app.dar does not exist: Sandtable looked for ${join(dir, "dars", "app.dar")}. ../wallet/spec/sandtable.app.json lists it too`,
    ),
    missing.err,
  );
  await mkdir(join(dir, "dars"));
  await writeFile(join(dir, "dars", "app.dar"), "not checked here");
  const found = await run();
  assert.equal(found.code, EXIT.ok, found.err);
  assert.match(found.out, /2 apps \(registry, wallet\), an SV and 2 validators, 0 parties, 0 users, 1 DAR\b/);
});

test("check: an app's workflow specs, checked apart from the network, which is ready to start either way", async () => {
  const h = await project();
  const workflow = (next: string) => ({
    apiVersion: "sandtable-workflow/v1",
    id: "transfer",
    title: "Transfer",
    summary: "The sender sends, and it is done.",
    roles: [{ id: "sender", title: "Sender" }],
    steps: [
      {
        id: "send",
        title: "Sender sends",
        summary: "The sender creates the transfer.",
        actor: "sender",
        create: { template: "#token:Token:Transfer" },
        visibleTo: ["sender"],
        next: [next],
      },
      { id: "done", title: "Done", summary: "It is done.", outcome: "success" },
    ],
  });
  await mkdir(join(h.dir, "registry", "workflows"), { recursive: true });
  await writeFile(
    join(h.dir, "registry", "sandtable.app.json"),
    JSON.stringify({
      apiVersion: "sandtable-app/v1",
      app: "registry",
      synchronizer: "global",
      validators: [{ id: "registry" }],
      workflows: [{ path: "./workflows/transfer.json" }],
    }),
  );
  await writeFile(
    join(h.dir, "sandtable.json"),
    JSON.stringify({
      apiVersion: "sandtable/v2",
      name: "tokens",
      stack: "splice-0.10.3",
      synchronizer: { id: "global" },
      apps: [{ path: "registry/sandtable.app.json" }],
    }),
  );
  const run = async (): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["check", h.dir], {
      cwd: "/",
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      fetch: () => Promise.reject(new Error("no daemon")),
      features: [],
      sleep: async () => undefined,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  await writeFile(join(h.dir, "registry", "workflows", "transfer.json"), JSON.stringify(workflow("done")));
  const sound = await run();
  assert.equal(sound.code, EXIT.ok, sound.err);
  assert.match(sound.out, /Its workflow spec is sound/);

  await writeFile(join(h.dir, "registry", "workflows", "transfer.json"), JSON.stringify(workflow("finish")));
  const broken = await run();
  assert.equal(broken.code, 1);
  assert.match(broken.out, /is ready to start/);
  assert.match(broken.err, /Its workflow specs have 1 problem. They change nothing on the network, which starts without them/);
  assert.match(broken.err, /registry\/workflows\/transfer.json steps.0.next.0: no step has the id "finish"/);
});

test("check and start refuse a v1 spec and print the same network as v2, which checks", async () => {
  const h = await project();
  await writeFile(join(h.dir, "sandtable.json"), JSON.stringify(PROJECT));
  const out: string[] = [];
  const err: string[] = [];
  const io = {
    cwd: h.dir,
    out: (text: string) => out.push(text),
    err: (text: string) => err.push(text),
    fetch: () => Promise.reject(new Error("no daemon")),
    features: [],
    sleep: async () => undefined,
  };
  assert.equal(await runCli(["check"], io as CliIo), 1);
  const said = err.join("\n");
  assert.match(said, /sandtable.json apiVersion: sandtable\/v1 is no longer read/);
  const form = said.slice(said.indexOf("{"));
  assert.deepEqual(JSON.parse(form), onDisk(PROJECT));
  const refused = await start(h, ["start", h.dir, "--yes"]);
  assert.equal(refused.code, 1);
  assert.equal(refused.started, 0, "nothing starts");
  assert.match(refused.err, /The same network as sandtable\/v2, to write over sandtable.json:/);

  await writeFile(join(h.dir, "sandtable.json"), form);
  assert.equal(await runCli(["check"], io as CliIo), EXIT.ok, err.join("\n"));
});

test("start: starts Sandtable, prints its address, brings the network up with --yes, and on Ctrl-C says what keeps running", { timeout: 120_000 }, async () => {
  const h = await project();
  const started = await start(h, ["start", h.dir, "--yes"]);
  assert.equal(started.code, EXIT.ok, `${started.out}\n${started.err}`);
  assert.equal(started.started, 1);
  assert.match(started.out, /Starting Sandtable for network demo/);
  assert.ok(started.out.indexOf("Sandtable is at http://127.0.0.1:") < started.out.indexOf("Bringing the network up"), "the address comes first");
  // The plan says what it interrupts before it is approved.
  assert.ok(started.out.indexOf("This interrupts or loses") < started.out.indexOf("is done."));
  assert.match(started.out, /Sandtable: http:\/\/127\.0\.0\.1:\d+\/#token=/);
  assert.match(started.out, /Sandtable runs until you press Ctrl-C, which stops it. The network's containers keep running/);
  assert.match(started.out, /Network demo keeps running, with its 3 units: their containers stay up/);
  assert.equal(started.stopped, 1, "Ctrl-C stopped the daemon");
  assert.equal(await readDaemonInfo(networkPaths(h.dir, "demo").daemon), null);

  // Started again, unchanged: nothing to do.
  const again = await start(h, ["start", h.dir]);
  assert.equal(again.code, EXIT.ok, again.err);
  assert.match(again.out, /Nothing to do: the network already matches the spec/);
});

test("start: on Ctrl-C, shared processes that run with no unit in them still count as running", async () => {
  const network = (hosts: [string, string][], units: [string, string][]): NetworkSnapshot =>
    ({
      name: "vault",
      hosts: hosts.map(([name, status]) => ({ name, status, units: [], memoryMiB: null, limitMiB: null })),
      units: units.map(([id, status]) => ({ id, status })),
    }) as unknown as NetworkSnapshot;
  const client = (snapshot: NetworkSnapshot | Error): DaemonClient => ({
    info: { url: "http://127.0.0.1:1", token: "t", pid: 1, startedAt: "" } as unknown as DaemonClient["info"],
    call: async <T>() => {
      if (snapshot instanceof Error) throw snapshot;
      return snapshot as T;
    },
  });
  const hosts = (status: string): [string, string][] => ["postgres", "canton", "splice"].map((name) => [name, status]);

  // A first start stopped before the SV became ready: no unit runs, the processes do.
  const halfStarted = await stillRunning(
    client(
      network(hosts("running"), [
        ["global", "absent"],
        ["bank-a", "absent"],
      ]),
    ),
  );
  assert.match(halfStarted ?? "", /^Network vault keeps running, with its shared processes postgres, canton, splice, though no unit runs: .*sandtable down/);
  const stray = await stillRunning(client(network(hosts("stray"), [["global", "stopped"]])));
  assert.match(stray ?? "", /keeps running, with its shared processes postgres, canton, splice/);
  assert.match((await stillRunning(client(network(hosts("running"), [["global", "running"]])))) ?? "", /keeps running, with its 1 unit:/);
  assert.equal(await stillRunning(client(network(hosts("stopped"), [["global", "stopped"]]))), "Network vault is not running.");
  assert.equal(await stillRunning(client(network(hosts("unknown"), [["global", "stopped"]]))), null, "unknown is never not running");
  assert.equal(await stillRunning(client(new Error("refused"))), null);
});

test("start: says when the web UI build is stale, and asks before it approves", { timeout: 120_000 }, async () => {
  const h = await project();
  const declined = await start(h, ["start", h.dir], { ask: "n", webBuildWarning: async () => "The web UI in apps/web/dist was built earlier" });
  assert.match(declined.err, /The web UI in apps\/web\/dist was built earlier/);
  assert.notEqual(declined.code, EXIT.ok);
  assert.equal(h.world.restarts, 0, "no plan ran");
  assert.equal(declined.stopped, 1);
  const fresh = await start(h, ["start", h.dir], { ask: "y", webBuildWarning: async () => null });
  assert.equal(fresh.code, EXIT.ok, fresh.err);
  assert.doesNotMatch(fresh.err, /web UI/);
});

test("start: a failure once the daemon has started stops it again; a broken spec starts nothing", { timeout: 120_000 }, async () => {
  const h = await project();
  const failed = await start(h, ["start", h.dir, "--yes"], {
    untilInterrupted: () => {
      throw new Error("Cannot access 'interrupted' before initialization");
    },
  });
  assert.equal(failed.started, 1);
  assert.notEqual(failed.code, EXIT.ok);
  assert.match(failed.err, /Cannot access 'interrupted' before initialization/);
  assert.equal(failed.stopped, 1, "the daemon it started is stopped");

  await writeFile(
    join(h.dir, "sandtable.json"),
    JSON.stringify(onDisk({ ...PROJECT, seed: { ...PROJECT.seed, dars: [{ path: "missing.dar", on: ["bank-a"] }] } })),
  );
  const broken = await start(h, ["start", h.dir, "--yes"]);
  assert.equal(broken.code, 1);
  assert.equal(broken.started, 0);
  assert.match(broken.err, /sandtable.json seed.dars.0.path: missing.dar does not exist: Sandtable looked for \S+\/missing.dar\nNothing was started\./);
});

test("start and check are listed first in help, and no feature may take their names", () => {
  const help = helpText(buildTable([]));
  assert.match(help, /Without a daemon to call first\n {2}start \[folder\] +Start Sandtable for a project folder/);
  assert.match(help, / {2}check \[folder\] +Check a project without a daemon/);
  assert.doesNotMatch(help, /\bopen\b|\bexamples\b|--into/);
  assert.throws(
    () => buildTable([{ feature: "check", commands: [{ name: "check", summary: "x", route: { method: "GET", path: "/api/check" }, arguments: [] }] }]),
    /already taken/,
  );
});

test("mcp passes every argument through to the MCP server and ends with its exit code, printing nothing", async () => {
  const given: string[][] = [];
  const out: string[] = [];
  const code = await runCli(["mcp", "--docs-only"], {
    cwd: "/p",
    out: (text) => out.push(text),
    err: () => undefined,
    fetch: async () => new Response(null, { status: 500 }),
    features: [],
    sleep: async () => undefined,
    runMcp: async (args) => {
      given.push(args);
      return 0;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(given, [["--docs-only"]]);
  assert.deepEqual(out, [], "standard output is the MCP client's");
  const errors: string[] = [];
  const missing = await runCli(["mcp", "--root", "/p/net"], {
    cwd: "/p",
    out: () => undefined,
    err: (text) => errors.push(text),
    fetch: async () => new Response(null, { status: 500 }),
    features: [],
    sleep: async () => undefined,
  });
  assert.equal(missing, 1);
  assert.match(errors.join("\n"), /cannot start the MCP server here/);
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
