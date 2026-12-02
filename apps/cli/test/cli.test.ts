import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { z } from "zod";
import { handler, route, type CliCommand, type Env, type NetworkSnapshot, type NoParams, type ServerModule } from "@sandtable/model";
import { readSpec } from "@sandtable/store";
import { EXIT, buildTable, discoverCliCommands, findCommand, parseArgv, runCli, type CliIo } from "../src/index.ts";
// TODO(testkit): use packages/testkit's fixture daemon once it exists.
import { createDaemon } from "../../daemon/src/index.ts";
import { harness, type Harness } from "../../../packages/services/test/fakes.ts";
import networkModule from "../../../features/network/server/index.ts";
import { cliCommands as networkCommands, type ConnectivityAnswer } from "../../../features/network/shared/index.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const echoRoute = route<{ id: string }, { text: string; count?: number }, unknown>("POST", "/api/demo/echo/:id");
const demoCommands: CliCommand[] = [
  {
    name: "demo echo",
    summary: "Echo a text",
    route: echoRoute,
    arguments: [
      { name: "id", description: "An id", required: true, in: "path" },
      { name: "text", description: "The text", required: true, in: "body" },
      { name: "count", description: "How often", required: false, in: "body" },
    ],
  },
];
const tagRoute = route<NoParams, { tags: string[] }, unknown>("POST", "/api/demo/tags");
demoCommands.push({
  name: "demo tags",
  summary: "Echo tags",
  route: tagRoute,
  arguments: [{ name: "tags", description: "Tags", required: true, in: "body", variadic: true }],
});
const kindsRoute = route<NoParams, Record<string, unknown>, unknown>("POST", "/api/demo/kinds");
demoCommands.push({
  name: "demo kinds",
  summary: "Echo arguments of every kind",
  route: kindsRoute,
  arguments: [
    { name: "name", description: "Text, never parsed", required: true, in: "body", kind: "string" },
    { name: "flag", description: "A flag", required: false, in: "body", kind: "boolean" },
    { name: "list", description: "Comma-separated", required: false, in: "body", kind: "list" },
    { name: "data", description: "JSON", required: false, in: "body", kind: "json" },
    { name: "file", description: "A file", required: false, in: "body", kind: "file" },
    { name: "refresh", description: "A flag in the query", required: false, in: "query", kind: "boolean" },
    { name: "count", description: "A whole number", required: false, in: "body", kind: "integer" },
  ],
});
const demoModule: ServerModule = {
  name: "demo",
  routes: [
    handler(echoRoute, z.strictObject({ text: z.string(), count: z.number().optional() }), async (request) => ({ id: request.params.id, ...request.body })),
    handler(tagRoute, z.strictObject({ tags: z.array(z.string()) }), async (request) => request.body),
    handler(kindsRoute, z.record(z.string(), z.unknown()), async (request) => ({ body: request.body, query: request.query })),
  ],
};

interface Session {
  h: Harness;
  run(...argv: string[]): Promise<{ code: number; out: string; err: string }>;
}

function io(cwd: string, out: string[], err: string[], withNetwork = false): CliIo {
  return {
    cwd,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: (url, init) => fetch(url, init),
    features: [{ feature: "demo", commands: demoCommands }, ...(withNetwork ? [{ feature: "network", commands: networkCommands }] : [])],
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs: 5,
    waitLimitMs: 10_000,
  };
}

// With `withNetwork`, the daemon mounts the network feature, and the CLI knows its commands.
async function session(withDaemon = true, withNetwork = false, prepare: (h: Harness) => Promise<void> = async () => undefined): Promise<Session> {
  const h = await harness();
  cleanups.push(() => h.cleanup());
  await prepare(h);
  if (withDaemon) {
    const daemon = createDaemon({
      root: h.dir,
      layout: h.ctx.layout,
      kinds: h.ctx.kinds,
      driver: h.ctx.driver,
      nodes: h.ctx.nodes,
      tokens: h.ctx.tokens,
      stack: async () => h.ctx.stack,
      upstreamDir: () => "/upstream",
      webDist: null,
      modules: withNetwork ? [demoModule, networkModule] : [demoModule],
      network: { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 },
      log: () => undefined,
    });
    await daemon.start();
    cleanups.push(() => daemon.stop());
  }
  return {
    h,
    run: async (...argv) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(argv, io(h.dir, out, err, withNetwork));
      return { code, out: out.join("\n"), err: err.join("\n") };
    },
  };
}

test("arguments, flags, and the command table", () => {
  assert.deepEqual(parseArgv(["approve", "plan-1", "a/b", "--root", "/x", "--json", "--tail=5"]), {
    words: ["approve", "plan-1", "a/b"],
    flags: { root: "/x", json: true, tail: "5" },
  });
  assert.throws(() => parseArgv(["logs", "--tail"]));
  const table = buildTable([{ feature: "demo", commands: demoCommands }]);
  assert.equal(findCommand(table, ["demo", "echo", "x"])?.command.name, "demo echo");
  assert.deepEqual(findCommand(table, ["demo", "echo", "x"])?.rest, ["x"]);
  assert.equal(findCommand(table, ["nothing"]), null);
  assert.throws(() => buildTable([{ feature: "demo", commands: [{ ...demoCommands[0], name: "status" } as CliCommand] }]), /already taken/);
  assert.throws(() => buildTable([{ feature: "other", commands: demoCommands }]), /outside \/api\/other/);
});

test("help lists the core's commands and each feature's", async () => {
  const { run } = await session(false);
  const help = await run("help");
  assert.equal(help.code, EXIT.ok);
  assert.match(help.out, /approve <id> \[steps\.\.\.\]/);
  assert.match(help.out, /Commands from the demo feature\n {2}demo echo <id> <text> \[count\]/);
  assert.equal((await run()).code, EXIT.usage);
  const unknown = await run("frobnicate");
  assert.equal(unknown.code, EXIT.usage);
  assert.match(unknown.err, /unknown command "frobnicate"/);
});

test("without a daemon the CLI says how to start one", async () => {
  const { run, h } = await session(false);
  const result = await run("status");
  assert.equal(result.code, EXIT.failed);
  assert.match(result.err, /no daemon is running for network demo/);
  assert.match(result.err, new RegExp(`--root ${h.dir}`));
  // The daemon this CLI comes with, by its full path, so the command works from any folder.
  assert.ok(result.err.includes(`node ${join(import.meta.dirname, "..", "..", "daemon", "src", "main.ts")} --root`), result.err);
  const elsewhere = await run("status", "--root", "/nonexistent-dir");
  assert.match(elsewhere.err, /no spec at \/nonexistent-dir\/sandtable.json/);
});

test("up prints what it interrupts, approves, and follows the plan to the end", async () => {
  const { run, h } = await session();
  const before = await run("status");
  assert.equal(before.code, EXIT.ok);
  assert.match(before.out, /bank-a +validator +absent/);

  const up = await run("up", "--yes");
  assert.equal(up.code, EXIT.ok, up.err);
  assert.match(up.out, /Plan plan-[\w-]+: Create network demo/);
  assert.match(up.out, /This interrupts or loses:\n {2}apply-2\/restart \(disruptive\)/);
  assert.match(up.out, /done +bank-b:identity/);
  assert.match(up.out, /is done\./);
  // The text before any step ran says what is interrupted.
  assert.ok(up.out.indexOf("This interrupts or loses") < up.out.indexOf("done       apply-2/restart"));

  const named = await runCli(["status", "--spec", join(h.dir, "sandtable.json")], io(tmpdir(), [], []));
  assert.equal(named, EXIT.ok);

  const after = await run("status", "--json");
  const snapshot = JSON.parse(after.out) as NetworkSnapshot;
  assert.ok(snapshot.units.every((unit) => unit.status === "running"));

  const again = await run("up", "--yes");
  assert.equal(again.code, EXIT.ok);
  assert.match(again.out, /Nothing to do/);

  const down = await run("down", "--yes");
  assert.equal(down.code, EXIT.ok, down.err);
  assert.match(down.out, /network\/stop \(disruptive\): Stop the network\n {6}interrupts: Every node stops. Data is kept/);
  const stopped = JSON.parse((await run("status", "--json")).out) as NetworkSnapshot;
  assert.ok(stopped.units.every((unit) => unit.status === "stopped"));
});

test("up leaves steps that delete data waiting unless told to approve them", async () => {
  const { run, h } = await session();
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const raw = read.raw as { validators: { id: string }[] };
  await h.writeSpec({ ...raw, validators: raw.validators.filter((unit) => unit.id !== "bank-b") });

  const held = await run("up", "--yes");
  assert.equal(held.code, EXIT.waiting);
  assert.match(held.out, /bank-b:condemn \(destructive\): Remove bank-b\n {6}loses: bank-b's databases/);
  assert.match(held.out, /Not approved, because some steps delete data or are uncertain: bank-b:condemn, bank-b:drop-databases/);
  assert.match(held.out, /Approve the plan with: sandtable approve plan-[\w-]+ bank-b:condemn apply\/restart bank-b:drop-databases/);
  assert.match(held.out, /waits for approval of bank-b:condemn/);
  assert.ok(h.world.databases.has("participant-bank-b"));

  const approved = await run("up", "--approve-destructive", "--yes");
  assert.equal(approved.code, EXIT.ok, approved.out + approved.err);
  assert.ok(!h.world.databases.has("participant-bank-b"));
  const status = await run("status");
  assert.match(status.out, /Departed/);
});

test("up and down ask before approving, and need --yes when nobody can be asked", async () => {
  const { h } = await session();
  const answers: string[] = [];
  const runAsking = async (answer: string | null, ...argv: string[]): Promise<{ code: number; out: string }> => {
    const out: string[] = [];
    const base = io(h.dir, out, []);
    const code = await runCli(argv, answer === null ? base : { ...base, ask: async (question) => (answers.push(question), answer) });
    return { code, out: out.join("\n") };
  };
  const unattended = await runAsking(null, "up");
  assert.equal(unattended.code, EXIT.waiting);
  assert.match(unattended.out, /Nothing was approved: give --yes/);

  const declined = await runAsking("n", "up");
  assert.equal(declined.code, EXIT.waiting);
  const waiting = JSON.parse((await runAsking(null, "plans", "--json")).out) as { state: string; steps: { id: string; state: string }[] }[];
  assert.equal(waiting[0]?.steps.find((step) => step.id === "apply-2/restart")?.state, "awaiting-approval", "nothing was approved");

  const accepted = await runAsking("y", "up");
  assert.equal(accepted.code, EXIT.ok, accepted.out);
  assert.equal(answers.length, 2);
  assert.match(answers[0] ?? "", /Approve and run these steps\?/);
});

test("approve without step ids approves only disruptive steps; steps that delete data need their ids", async () => {
  const { run, h } = await session();
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  const read = await readSpec(h.ctx.project.spec);
  assert.ok(read.ok);
  const raw = read.raw as { validators: { id: string }[] };
  await h.writeSpec({ ...raw, validators: raw.validators.filter((unit) => unit.id !== "bank-b") });
  const planned = await run("plan");
  const id = /Plan (plan-[\w-]+)/.exec(planned.out)?.[1] ?? "";
  assert.match(planned.out, new RegExp(`Approve with: sandtable approve ${id} bank-b:condemn apply/restart bank-b:drop-databases`));
  const bare = await run("approve", id);
  assert.equal(bare.code, EXIT.waiting);
  assert.match(bare.out, /approved only by name/);
  assert.ok(h.world.databases.has("participant-bank-b"), "nothing was approved");
  const named = await run("approve", id, "bank-b:condemn", "apply/restart", "bank-b:drop-databases", "--wait");
  assert.equal(named.code, EXIT.ok, named.out);
  assert.ok(!h.world.databases.has("participant-bank-b"));
});

test("plan, then approve every waiting step, and follow it", async () => {
  const { run } = await session();
  const planned = await run("plan");
  assert.equal(planned.code, EXIT.ok);
  const id = /Plan (plan-[\w-]+)/.exec(planned.out)?.[1] ?? "";
  assert.match(planned.out, new RegExp(`Approve with: sandtable approve ${id}`));
  assert.match((await run("plans")).out, new RegExp(id));
  // Safe steps run before the approval arrives.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const approved = await run("approve", id, "--wait");
  assert.equal(approved.code, EXIT.ok, approved.err);
  assert.match(approved.out, /Approving in plan plan-[\w-]+, Create network demo:\n {2}apply-2\/restart \(disruptive\)/);
  assert.match(approved.out, /is done/);
  const undecidable = await run("decide", id, "global:create", "mark-done");
  assert.equal(undecidable.code, EXIT.failed);
  assert.match(undecidable.err, /error invalid-request: plan .* is done/);
  assert.equal((await run("decide", id, "global:create", "maybe")).code, EXIT.usage);
  const nothing = await run("approve", id);
  assert.match(nothing.out, /Nothing in plan .* waits for approval/);
  assert.match((await run("cancel")).out, /No plan is open/);
});

test("errors from the daemon are printed with their code and details", async () => {
  const { run } = await session();
  const missing = await run("approve", "plan-nope");
  assert.equal(missing.code, EXIT.failed);
  assert.match(missing.err, /error not-found: no plan plan-nope/);
  const usage = await run("logs");
  assert.equal(usage.code, EXIT.usage);
  assert.match(usage.err, /needs <id>/);
});

test("logs and env", async () => {
  const { run, h } = await session();
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  h.world.logLines["st-demo-canton"] = ["2026-11-30T10:00:01.000Z INFO participant bank-a connected"];
  const logs = await run("logs", "bank-a", "--tail", "10");
  assert.equal(logs.code, EXIT.ok);
  assert.match(logs.out, /2026-11-30T10:00:01.000Z canton +INFO participant bank-a connected/);
  const env = JSON.parse((await run("env")).out) as { network: string; units: unknown[] };
  assert.equal(env.network, "demo");
  assert.equal(env.units.length, 3);
});

test("env prints the contract as JSON, a dotenv file, or shell lines, and refuses other formats", async () => {
  const { run } = await session();
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  const json = JSON.parse((await run("env", "--format", "json")).out) as { version: number };
  assert.equal(json.version, 1);
  const dotenv = await run("env", "--format", "dotenv");
  assert.equal(dotenv.code, EXIT.ok, dotenv.err);
  assert.match(dotenv.out, /^SANDTABLE_NETWORK=demo$/m);
  assert.match(dotenv.out, /^SANDTABLE_BANK_A_JSON_API=http:\/\/127\.0\.0\.1:\d+$/m);
  assert.match(dotenv.out, /^SANDTABLE_BANK_A_ADMIN_TOKEN=token-for-ledger-api-user$/m);
  assert.match((await run("env", "shell")).out, /^export SANDTABLE_AUDIENCE=https:\/\/canton\.network\.global$/m, "the format may be given in place");
  const unknown = await run("env", "--format", "yaml");
  assert.equal(unknown.code, EXIT.usage);
  assert.match(unknown.err, /--format is one of json, dotenv, shell/);
});

test("status and env take --app: that app's validators and its part of the contract, and an app the network lacks is refused", async () => {
  const { run } = await session(true, false, async (h) => {
    await writeFile(
      join(h.dir, "sandtable.json"),
      JSON.stringify({
        apiVersion: "sandtable/v2",
        name: "demo",
        stack: "splice-0.10.3",
        synchronizer: { id: "global" },
        apps: [{ path: "registry.app.json" }],
        validators: [{ id: "bank-a" }],
      }),
    );
    await writeFile(
      join(h.dir, "registry.app.json"),
      JSON.stringify({ apiVersion: "sandtable-app/v1", app: "registry", synchronizer: "global", validators: [{ id: "issuer" }] }),
    );
  });
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  const status = JSON.parse((await run("status", "--app", "registry", "--json")).out) as NetworkSnapshot;
  assert.deepEqual(
    status.units.map((unit) => unit.id),
    ["issuer"],
  );
  const env = JSON.parse((await run("env", "--app", "registry")).out) as Env;
  assert.deepEqual(
    env.units.map((unit) => unit.id),
    ["issuer"],
  );
  assert.deepEqual(
    env.apps.map((app) => app.id),
    ["registry"],
  );
  const whole = JSON.parse((await run("env")).out) as Env;
  assert.deepEqual(
    whole.units.map((unit) => unit.id),
    ["global", "issuer", "bank-a"],
  );
  const unknown = await run("status", "--app", "dex");
  assert.equal(unknown.code, EXIT.usage);
  assert.match(unknown.err, /the network has no app dex: its apps are registry/);
});

test("env fills a template, minting the tokens it asks for, and writes it owner-only", async () => {
  const { run, h } = await session();
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  await writeFile(
    join(h.dir, "app.env.tmpl"),
    "LEDGER={{ units.bank-a.endpoints.json-api }}\nTOKEN={{ token bank-a alice-app }}\nRAW=\\{{ network }}\nNET={{network}}\n",
  );
  const printed = await run("env", "--template", "app.env.tmpl");
  assert.equal(printed.code, EXIT.ok, printed.err);
  assert.match(printed.out, /^LEDGER=http:\/\/127\.0\.0\.1:\d+\nTOKEN=token-for-alice-app\nRAW=\{\{ network \}\}\nNET=demo$/);

  const written = await run("env", "--template", "app.env.tmpl", "--out", "out/.env");
  assert.equal(written.code, EXIT.failed, "a folder that does not exist is not made");
  assert.match(written.err, /cannot be written/);
  await mkdir(join(h.dir, "out"));
  const again = await run("env", "--template", "app.env.tmpl", "--out", "out/.env");
  assert.equal(again.code, EXIT.ok, again.err);
  assert.match(again.out, /Wrote .*out\/\.env, readable by you only/);
  assert.match(await readFile(join(h.dir, "out", ".env"), "utf8"), /^TOKEN=token-for-alice-app$/m);
  assert.equal((await stat(join(h.dir, "out", ".env"))).mode & 0o777, 0o600);
  const dotenv = await run("env", "--format", "dotenv", "--out", "out/.env");
  assert.equal(dotenv.code, EXIT.ok);
  assert.match(await readFile(join(h.dir, "out", ".env"), "utf8"), /^SANDTABLE_NETWORK=demo$/m);

  await writeFile(join(h.dir, "bad.tmpl"), "ok {{ network }}\n{{ units.bank-z.endpoints.json-api }}\n{{ nonsense }}\n");
  const bad = await run("env", "--template", "bad.tmpl");
  assert.equal(bad.code, EXIT.failed);
  assert.match(bad.err, /bad\.tmpl cannot be filled in:\n {2}line 2: .*network demo has no unit bank-z.*\n {2}line 3: unknown placeholder \{\{ nonsense \}\}/);
  assert.equal((await run("env", "--template", "missing.tmpl")).code, EXIT.failed);
  assert.equal((await run("env", "--template", "app.env.tmpl", "--format", "dotenv")).code, EXIT.usage);
});

test("token prints a token for a user on a unit, and only the token, for scripts", async () => {
  const { run } = await session();
  const early = await run("token", "alice-app", "--on", "bank-a");
  assert.equal(early.code, EXIT.failed);
  assert.match(early.err, /error not-found: unit bank-a has not been created yet/);
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  const plain = await run("token", "alice-app", "--on", "bank-a");
  assert.equal(plain.code, EXIT.ok, plain.err);
  assert.equal(plain.out, "token-for-alice-app");
  assert.deepEqual(JSON.parse((await run("token", "alice-app", "--on", "bank-a", "--json")).out), {
    unit: "bank-a",
    user: "alice-app",
    audience: "https://canton.network.global",
    token: "token-for-alice-app",
  });
  const missing = await run("token", "alice-app");
  assert.equal(missing.code, EXIT.usage);
  assert.match(missing.err, /"token" needs <on>/);
  const invalid = await run("token", "Alice", "--on", "bank-a");
  assert.equal(invalid.code, EXIT.failed);
  assert.match(invalid.err, /error invalid-request/);
});

test("a feature's command calls its route without the CLI knowing the feature", async () => {
  const { run } = await session();
  const result = await run("demo", "echo", "x y", "hello", "--count", "3");
  assert.equal(result.code, EXIT.ok, result.err);
  assert.deepEqual(JSON.parse(result.out), { id: "x y", text: "hello", count: 3 });
  const invalid = await run("demo", "echo", "x", "--text", "5");
  assert.equal(invalid.code, EXIT.failed);
  assert.match(invalid.err, /error invalid-request/);
  assert.match(invalid.err, /text:/);
});

test("a variadic argument takes every remaining word, as a list", async () => {
  const { run } = await session();
  const result = await run("demo", "tags", "red", "green", "blue");
  assert.equal(result.code, EXIT.ok, result.err);
  assert.deepEqual(JSON.parse(result.out), { tags: ["red", "green", "blue"] });
  assert.deepEqual(JSON.parse((await run("demo", "tags", "--tags", "a,b")).out), { tags: ["a", "b"] });
  assert.match((await run("help")).out, /demo tags <tags\.\.\.>/);
  assert.match((await run("help")).out, /approve <id> \[steps\.\.\.\]/);
  const bad = [
    {
      name: "x",
      summary: "x",
      route: { method: "GET" as const, path: "/api/bad/x/:a" },
      arguments: [{ name: "a", description: "a", required: true, in: "path" as const, variadic: true }],
    },
  ];
  assert.throws(() => buildTable([{ feature: "bad", commands: bad }]), /only its last argument may be variadic/);
});

test("argument kinds: text as given, flags without a value, lists split, whole numbers, JSON parsed, files made absolute", async () => {
  const { h, run } = await session();
  const all = await run("demo", "kinds", "007", "--flag", "--list", "a, b,,c", "--data", '{"x":[1]}', "--file", "dist/app.dar", "--refresh", "--count", "42");
  assert.equal(all.code, EXIT.ok, all.err);
  assert.deepEqual(JSON.parse(all.out), {
    body: { name: "007", flag: true, list: ["a", "b", "c"], data: { x: [1] }, file: join(h.dir, "dist", "app.dar"), count: 42 },
    query: { refresh: "true" },
  });
  // A flag before a positional word does not take it as its value; false is given with = or as the next word.
  assert.deepEqual(JSON.parse((await run("demo", "kinds", "--flag", "true-name")).out).body, { name: "true-name", flag: true });
  assert.deepEqual(JSON.parse((await run("demo", "kinds", "n", "--flag=false")).out).body, { name: "n", flag: false });
  assert.deepEqual(JSON.parse((await run("demo", "kinds", "n", "--flag", "false")).out).body, { name: "n", flag: false });
  // As a positional word, a flag must be true or false; JSON must be JSON.
  const notBoolean = await run("demo", "kinds", "n", "maybe");
  assert.equal(notBoolean.code, EXIT.usage);
  assert.match(notBoolean.err, /--flag is a flag/);
  const notNumber = await run("demo", "kinds", "n", "--count", "4.5");
  assert.equal(notNumber.code, EXIT.usage);
  assert.match(notNumber.err, /--count is a whole number, not "4.5"/);
  const notJson = await run("demo", "kinds", "n", "--data", "{x");
  assert.equal(notJson.code, EXIT.usage);
  assert.match(notJson.err, /<data> must be JSON/);
  // A file path that is absolute stays as it is.
  assert.equal(JSON.parse((await run("demo", "kinds", "n", "--file", "/abs/app.dar")).out).body.file, "/abs/app.dar");
  assert.match((await run("help")).out, /demo kinds <name> \[--flag\] \[list\] \[data\] \[file\] \[--refresh\] \[count\]/);
});

test("feature commands are discovered from features/<name>/shared/index.ts", async () => {
  const features = await mkdtemp(join(tmpdir(), "st-cli-features-"));
  cleanups.push(() => rm(features, { recursive: true, force: true }));
  await mkdir(join(features, "alpha", "shared"), { recursive: true });
  await writeFile(
    join(features, "alpha", "shared", "index.ts"),
    'export const cliCommands = [{ name: "alpha ping", summary: "Ping", route: { method: "GET", path: "/api/alpha/ping" }, arguments: [] }];\n',
  );
  await mkdir(join(features, "beta", "shared"), { recursive: true });
  await writeFile(join(features, "beta", "shared", "index.ts"), "export const routes = {};\n");
  const found = await discoverCliCommands(features);
  assert.deepEqual(
    found.map((item) => [item.feature, item.commands.map((command) => command.name)]),
    [["alpha", ["alpha ping"]]],
  );
  await mkdir(join(features, "gamma", "shared"), { recursive: true });
  await writeFile(join(features, "gamma", "shared", "index.ts"), "export const cliCommands = [{ name: 1 }];\n");
  await assert.rejects(discoverCliCommands(features), /must be a list of CliCommand/);
});

test("in the installed package, feature commands are discovered from features/<name>/shared/index.js", async () => {
  const root = await mkdtemp(join(tmpdir(), "st-cli-features-js-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), '{ "type": "module" }\n');
  const features = join(root, "features");
  await mkdir(join(features, "alpha", "shared"), { recursive: true });
  await writeFile(
    join(features, "alpha", "shared", "index.js"),
    'export const cliCommands = [{ name: "alpha ping", summary: "Ping", route: { method: "GET", path: "/api/alpha/ping" }, arguments: [] }];\n',
  );
  await mkdir(join(features, "beta", "shared"), { recursive: true });
  await writeFile(join(features, "beta", "shared", "index.ts"), "export const cliCommands = [];\n");
  assert.deepEqual(
    (await discoverCliCommands(features, ".js")).map((item) => item.feature),
    ["alpha"],
  );
  assert.deepEqual(
    (await discoverCliCommands(features, ".ts")).map((item) => item.feature),
    ["beta"],
  );
});

test("offline says what it interrupts and changes nothing until --confirm; online brings the validator back", async () => {
  const { run, h } = await session(true, true);
  assert.equal((await run("up", "--yes")).code, EXIT.ok);
  h.world.participant("bank-a");
  const restarts = h.world.restarts;

  const preview = await run("offline", "bank-a");
  assert.equal(preview.code, EXIT.ok, preview.err);
  const said = JSON.parse(preview.out) as ConnectivityAnswer;
  assert.equal(said.plan, null);
  assert.match(said.statement.join(" "), /bank-a stops seeing and confirming transactions, and its apps get errors, until it is brought online/);
  assert.match(said.statement.at(-1) ?? "", /Nothing was changed\. Confirm to take it offline/);
  assert.equal(h.world.connected("bank-a"), true, "nothing changed");

  const taken = JSON.parse((await run("offline", "bank-a", "--confirm")).out) as ConnectivityAnswer;
  assert.ok(taken.plan);
  assert.equal(taken.plan.title, "Take bank-a offline");
  assert.ok(taken.plan.steps.every((step) => step.class === "safe"));
  for (let i = 0; i < 400 && h.world.connected("bank-a"); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.world.connected("bank-a"), false);
  const status = await run("status");
  assert.match(status.out, /bank-a +validator +stopped +ports \d+ +offline/);

  const again = await run("offline", "bank-a", "--confirm");
  assert.equal(again.code, EXIT.failed);
  assert.match(again.err, /bank-a is offline already/);
  const sv = await run("offline", "global", "--confirm");
  assert.equal(sv.code, EXIT.failed);
  assert.match(sv.err, /global is the sv\. Only validators are taken offline/);

  const online = JSON.parse((await run("online", "bank-a")).out) as ConnectivityAnswer;
  assert.equal(online.plan?.title, "Bring bank-a online");
  for (let i = 0; i < 400 && !h.world.connected("bank-a"); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.world.connected("bank-a"), true);
  assert.equal(h.world.restarts, restarts, "neither restarted the shared processes");
  const help = await run("help");
  assert.match(help.out, /offline <id> \[--confirm\]/);
});

test("a plan that fails while the person reads it shows the failed step and why, not a refused approval", async () => {
  const { h } = await session();
  h.world.refusePreflight = "Docker's disk has 12 MiB free";
  const out: string[] = [];
  const err: string[] = [];
  const base = io(h.dir, out, err);
  const plans = async (): Promise<{ state: string }[]> => {
    const listed: string[] = [];
    await runCli(["plans", "--json"], io(h.dir, listed, []));
    return JSON.parse(listed.join("\n")) as { state: string }[];
  };
  // The person answers only once the plan's safe steps have already failed.
  const ask = async (): Promise<string> => {
    for (let tries = 0; tries < 200 && (await plans())[0]?.state !== "failed"; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    return "y";
  };
  const code = await runCli(["up"], { ...base, ask });
  assert.equal(code, EXIT.failed);
  assert.match(out.join("\n"), /failed before the approval reached it, so nothing was approved/);
  assert.match(err.join("\n"), /preflight failed: pre-flight refused: Docker's disk has 12 MiB free/);
  assert.doesNotMatch(err.join("\n"), /invalid-request/);
});

test("while a step runs, up prints how long it has run and what it waits for", async () => {
  const { h } = await session();
  let release!: () => void;
  h.world.holdWait = new Promise((resolve) => (release = resolve));
  const letGo = (): void => {
    h.world.holdWait = null;
    release();
  };
  // The wait is let go once its progress line is out, or after a long while so a broken run ends.
  const fallback = setTimeout(letGo, 30_000);
  const out: string[] = [];
  const base = io(h.dir, out, []);
  const code = await runCli(["up", "--yes"], {
    ...base,
    progressEveryMs: 20,
    out: (text) => {
      out.push(text);
      if (/running {4}apply-1\/wait, \d+s so far: waiting for the fake hosts/.test(text)) letGo();
    },
  });
  clearTimeout(fallback);
  assert.equal(code, EXIT.ok);
  assert.match(out.join("\n"), /running {4}apply-1\/wait, \d+s so far: waiting for the fake hosts/);
});

test("durations read as seconds, minutes, or hours", async () => {
  const { formatDuration } = await import("../src/format.ts");
  assert.equal(formatDuration(4_400), "4s");
  assert.equal(formatDuration(125_000), "2m 05s");
  assert.equal(formatDuration(3_720_000), "1h 02m");
});
