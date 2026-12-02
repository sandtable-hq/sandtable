// Qualification suite: the hello sample started with one command (PLAN.md section 18, milestone A,
// phase A6). Starts samples/hello the way a person does, with `sandtable start --yes`, and checks
// what start promises:
//
//   1. it prints Sandtable's address with its session token before the network is up
//   2. the network comes up: the SV, bank-a, and bank-b run, and the seed allocates issuer, alice,
//      and bob, and creates their users
//   3. the connection contract gives what an app needs to connect: each validator's JSON Ledger API,
//      the parties by alias, and a token for a seeded user that the validator accepts
//   4. Ctrl-C stops Sandtable and says what of the network keeps running
//
// Run with `npm run qualify -- samples`. Needs Docker with about 5 GB free. The sample is copied into
// the suite's folder and started there, as network qual-hello on port base 35000, so this suite does
// not touch samples/hello or a network of yours.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import { coreRoutes, type Env } from "@sandtable/model";
import { createControlClient, type ControlClient } from "@sandtable/testkit";
import { qualificationContext } from "../harness/context.ts";
import { stopAll, waitUntil } from "../harness/control.ts";
import { redactToken, SESSION_TOKEN_ENV } from "../harness/daemon.ts";
import { PLAN_TIMEOUT } from "../harness/suite.ts";

const NETWORK = "qual-hello";
const PORT_BASE = 35000;
// How to run the CLI, split on spaces. `start` and its arguments are appended.
const CLI = process.env["SANDTABLE_QUAL_CLI"]?.trim().split(/\s+/) ?? ["node", "--disable-warning=ExperimentalWarning", "apps/cli/src/main.ts"];

const ctx = qualificationContext("samples");
const projectDir = join(ctx.workdir, "hello");
const sessionToken = randomBytes(24).toString("base64url");

let started: StartProcess | null = null;
let daemon: ControlClient | null = null;
let printedBeforeUp = false;

interface StartProcess {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

// Runs `sandtable start <folder> --yes` in the foreground, as a person would, and keeps what it prints.
function runStart(): StartProcess {
  const [command = "node", ...args] = CLI;
  const child = spawn(command, [...args, "start", projectDir, "--yes"], {
    cwd: ctx.root,
    // The daemon start runs inherits the environment, so it takes this session token.
    env: { ...process.env, [SESSION_TOKEN_ENV]: sessionToken },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const log = join(ctx.workdir, "start.log");
  const onOutput = (chunk: Buffer): void => {
    const text = chunk.toString("utf8");
    output += text;
    appendFile(log, redactToken(text), { mode: 0o600 }).catch(() => undefined);
  };
  child.stdout?.on("data", onOutput);
  child.stderr?.on("data", onOutput);
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, output: () => output, exited };
}

// Sandtable's address as start prints it: http://127.0.0.1:<port>/#token=<token>.
function printedAddress(output: string): { origin: string; token: string } | null {
  const match = /(https?:\/\/127\.0\.0\.1:\d+)\/#token=([^\s&]+)/.exec(output);
  return match?.[1] !== undefined && match[2] !== undefined ? { origin: match[1], token: decodeURIComponent(match[2]) } : null;
}

before(async () => {
  // The sample is copied over the files of an earlier run. Its .sandtable/ folder, with the
  // network's state, is kept: nothing here deletes.
  await mkdir(projectDir, { recursive: true });
  await cp(join(ctx.root, "samples", "hello"), projectDir, {
    recursive: true,
    force: true,
    filter: (path) => ![".daml", ".sandtable"].includes(basename(path)),
  });
  const specPath = join(projectDir, "sandtable.json");
  const spec = JSON.parse(await readFile(specPath, "utf8")) as { name: string; stack: string; runtime: { portBase: number } };
  spec.name = NETWORK;
  spec.stack = ctx.stack;
  spec.runtime.portBase = PORT_BASE;
  await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`);

  started = runStart();
  const address = await waitUntil(
    "sandtable start to print Sandtable's address",
    async () => {
      if (started?.child.exitCode !== null) throw new Error(`sandtable start exited early:\n${redactToken(started?.output() ?? "").slice(-3000)}`);
      return printedAddress(started.output()) ?? undefined;
    },
    { timeoutMs: PLAN_TIMEOUT, intervalMs: 500 },
  );
  printedBeforeUp = !started.output().includes("is done.");
  daemon = createControlClient({ baseUrl: address.origin, token: address.token });
  await waitUntil(
    "sandtable start to bring the network up",
    async () => (started?.output().includes("Sandtable runs until you press Ctrl-C") ? true : undefined),
    { timeoutMs: PLAN_TIMEOUT, intervalMs: 2000 },
  );
});

after(async () => {
  if (daemon !== null && !ctx.keep) {
    try {
      await stopAll(daemon, PLAN_TIMEOUT);
    } catch (error) {
      console.error(`could not stop the network: ${String(error)}`);
    }
  }
  if (started !== null && started.child.exitCode === null) {
    // Ctrl-C, as a person stops `sandtable start`.
    started.child.kill("SIGINT");
    const timer = setTimeout(() => started?.child.kill("SIGKILL"), 60_000);
    await started.exited;
    clearTimeout(timer);
  }
});

test("sandtable start --yes prints Sandtable's address first, then brings the network up", async () => {
  assert.ok(printedBeforeUp, "the address came before the plan finished");
  assert.ok(daemon, "the address carries the session token");
  const network = await daemon.call(coreRoutes.network);
  assert.equal(network.name, NETWORK);
  const statuses = Object.fromEntries(network.units.map((unit) => [unit.id, unit.status]));
  assert.deepEqual(statuses, { global: "running", "bank-a": "running", "bank-b": "running" });
});

test("the connection contract gives each validator's JSON Ledger API, the parties, and a token the node accepts", async () => {
  assert.ok(daemon);
  const env: Env = await daemon.call(coreRoutes.env);
  const bankA = env.units.find((unit) => unit.id === "bank-a");
  const bankB = env.units.find((unit) => unit.id === "bank-b");
  assert.ok(bankA && bankB, "both validators are in the contract");
  assert.ok(bankA.parties["issuer"] && bankA.parties["alice"], "issuer and alice on bank-a");
  assert.ok(bankB.parties["bob"], "bob on bank-b");
  const jsonApi = bankA.endpoints.find((endpoint) => endpoint.name === "json-api")?.address;
  assert.ok(jsonApi, "bank-a's JSON Ledger API");
  const { token } = await daemon.call(coreRoutes.token, { body: { user: "alice-app", unit: "bank-a" } });
  const rights = await fetch(`${jsonApi}/v2/users/alice-app/rights`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(rights.status, 200, await rights.text());
});

test("Ctrl-C stops Sandtable and says what of the network keeps running", { skip: ctx.keep ? "SANDTABLE_QUAL_KEEP is 1" : false }, async () => {
  assert.ok(started && daemon);
  // Stopped first through Sandtable, so the suite leaves nothing running: start then says so.
  await stopAll(daemon, PLAN_TIMEOUT);
  daemon = null;
  started.child.kill("SIGINT");
  const timer = setTimeout(() => started?.child.kill("SIGKILL"), 60_000);
  await started.exited;
  clearTimeout(timer);
  assert.match(started.output(), /Stopping Sandtable\./);
  assert.match(started.output(), /Network qual-hello is not running\./);
});
