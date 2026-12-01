// Qualification suite: the hello example (PLAN.md section 18, phase A2's exit). Opens
// examples/hello the way a person does, with `sandtable open --yes`, and drives its app gateway with
// the example's own client module, as alice, bob, and the issuer:
//
//   1. the example opens with one command: its app is served on its own address, with app.json
//      and no token, and the gateway refuses validators and users the app does not declare
//   2. the issuer gives alice a token on bank-a: alice holds it, and bank-b holds no event of it
//   3. alice offers it to bob: bank-b sees the offer's creation, not the token or the exercise
//   4. bob accepts: the token is bob's and signed by the issuer, alice witnessed its creation but
//      does not hold it, and the issuer's validator does
//
// Each step is checked on the ledger through the gateway, and across validators through Sandtable's
// privacy view.
//
// Run with `npm run qualify -- examples`. Needs Docker with about 5 GB free, and phase A2's
// `sandtable open`. The example is copied into the suite's folder and opened there, as network
// qual-hello on port base 35000, so this suite does not touch examples/hello or a network of yours.
// Assumptions about `sandtable open` that nothing has checked yet are marked "Assumes".

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import type { VisibilityCell } from "@sandtable/model";
import { ledgerRoutes, presentCell, type PrivacyRow } from "@sandtable/feature-ledger/shared";
import { createControlClient, type ControlClient } from "@sandtable/testkit";
import { connect, SandtableError, type Contract, type LedgerClient, type Sandtable } from "../../examples/template/ui/sandtable.js";
import { qualificationContext } from "../harness/context.ts";
import { stopAll } from "../harness/control.ts";
import { redactToken, SESSION_TOKEN_ENV } from "../harness/daemon.ts";
import { MINUTE, PLAN_TIMEOUT } from "../harness/suite.ts";

const NETWORK = "qual-hello";
const PORT_BASE = 35000;
const TOKEN = "#sandtable-hello:Hello:Token";
const OFFER = "#sandtable-hello:Hello:TransferOffer";
// How to run the CLI, split on spaces. `open` and its arguments are appended.
// Assumes: the CLI's entry is apps/cli/src/main.ts and phase A2 adds `open <folder> --yes` to it.
const CLI = process.env["SANDTABLE_QUAL_CLI"]?.trim().split(/\s+/) ?? ["node", "apps/cli/src/main.ts"];
// An idle participant reached a record time within a minute in the spike (E6).
const SETTLE_MS = 3 * MINUTE;

const ctx = qualificationContext("examples");
const exampleDir = join(ctx.workdir, "hello");
const sessionToken = randomBytes(24).toString("base64url");
// Unique per run, so the tokens of an earlier run on the same network are told apart.
const run = Date.now().toString(36);

let open: OpenProcess | null = null;
let appUrl = "";
let sandtable: Sandtable;
let daemon: ControlClient | null = null;
const party = { issuer: "", alice: "", bob: "" };
const tx: { issue?: string; offer?: string; accept?: string; token?: string; offerId?: string; bobsToken?: string } = {};

// ---- Opening the example --------------------------------------------------------------------

interface OpenProcess {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

// Runs `sandtable open <folder> --yes` in the foreground, as a person would, and keeps what it prints.
function startOpen(): OpenProcess {
  const [command = "node", ...args] = CLI;
  const child = spawn(command, [...args, "open", exampleDir, "--yes"], {
    cwd: ctx.root,
    // Assumes: the daemon `sandtable open` starts inherits the environment, so it takes this
    // session token, as the daemon does when started on its own.
    env: { ...process.env, [SESSION_TOKEN_ENV]: sessionToken },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const log = join(ctx.workdir, "open.log");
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

// Every loopback address the command printed. Sandtable's carries #token=; the apps' do not.
// Assumes: `sandtable open` prints Sandtable's address as the daemon does, with #token=, and each
// app's address as http://127.0.0.1:<port>/.
function printedUrls(output: string): { sandtable: { origin: string; token: string } | null; others: string[] } {
  let found: { origin: string; token: string } | null = null;
  const others = new Set<string>();
  for (const match of output.matchAll(/(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?(#token=([^\s&]+))?/g)) {
    const [, origin, , token] = match;
    if (origin === undefined) continue;
    if (token !== undefined) found = { origin, token };
    else others.add(origin);
  }
  if (found !== null) others.delete(found.origin);
  return { sandtable: found, others: [...others] };
}

async function appJsonOf(origin: string): Promise<{ app?: { id?: string } } | null> {
  try {
    const response = await fetch(`${origin}/sandtable/app.json`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    return (await response.json()) as { app?: { id?: string } };
  } catch {
    return null;
  }
}

// Polls until `check` returns a value, and fails with the last error, or `sandtable open`'s output if
// it exits first.
async function until<T>(what: string, check: () => Promise<T | undefined>, timeoutMs: number, intervalMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  for (;;) {
    if (open !== null && open.child.exitCode !== null)
      throw new Error(`sandtable open exited with ${open.child.exitCode} while waiting for ${what}. Output:\n${redactToken(open.output()).slice(-3000)}`);
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline)
      throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}${last === null ? "" : ` (last: ${String(last)})`}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

before(async () => {
  // The example is copied over the files of an earlier run. Its .sandtable/ folder, with the
  // network's state and the approval, is kept: nothing here deletes.
  await mkdir(exampleDir, { recursive: true });
  const source = join(ctx.root, "examples", "hello");
  await cp(source, exampleDir, { recursive: true, force: true, filter: (path) => ![".daml", ".sandtable"].includes(basename(path)) });
  const specPath = join(exampleDir, "sandtable.json");
  const spec = JSON.parse(await readFile(specPath, "utf8")) as { name: string; stack: string; runtime: { portBase: number } };
  spec.name = NETWORK;
  spec.stack = ctx.stack;
  spec.runtime.portBase = PORT_BASE;
  await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`);

  open = startOpen();
  appUrl = await until(
    "sandtable open to print the hello app's address",
    async () => {
      for (const origin of printedUrls(open?.output() ?? "").others) {
        if ((await appJsonOf(origin))?.app?.id === "hello") return origin;
      }
      return undefined;
    },
    PLAN_TIMEOUT,
  );
  const printed = printedUrls(open.output()).sandtable;
  if (printed !== null) daemon = createControlClient({ baseUrl: printed.origin, token: printed.token });

  // The seed allocates the parties after the units come up; app.json lists each once it has an id.
  sandtable = await until(
    "the seed to allocate issuer, alice, and bob",
    async () => {
      const connected = await connect({ base: appUrl });
      party.issuer = connected.party("issuer", "bank-a");
      party.alice = connected.party("alice", "bank-a");
      party.bob = connected.party("bob", "bank-b");
      return connected;
    },
    PLAN_TIMEOUT,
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
  if (open !== null && open.child.exitCode === null) {
    // Ctrl-C, as a person stops `sandtable open`.
    open.child.kill("SIGINT");
    const timer = setTimeout(() => open?.child.kill("SIGKILL"), 60_000);
    await open.exited;
    clearTimeout(timer);
  }
});

// ---- Reading the ledger -----------------------------------------------------------------------

const clientOf = (user: string): LedgerClient => sandtable.as(user);

async function contractsOf(user: string): Promise<Contract[]> {
  return clientOf(user).activeContracts({ templateIds: [TOKEN, OFFER] });
}

// Reads a user's active contracts until `done` holds, for what reaches another validator a little
// after the submitter's answer. Returns the last read either way, so a failing assertion shows it.
async function contractsUntil(user: string, done: (contracts: Contract[]) => boolean, timeoutMs = SETTLE_MS): Promise<Contract[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const contracts = await contractsOf(user);
    if (done(contracts) || Date.now() > deadline) return contracts;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

const WILDCARD = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };

// One update as a party sees it on its own validator, through the gateway: POST
// /v2/updates/update-by-id with the update format packages/canton-client sends. Null when the node
// answers UPDATE_NOT_FOUND.
async function updateAs(user: string, updateId: string): Promise<Record<string, unknown>[] | null> {
  const client = clientOf(user);
  const parties = client.actAs;
  const byParty = Object.fromEntries(parties.map((id) => [id, WILDCARD]));
  const updateFormat = {
    includeTransactions: { eventFormat: { filtersByParty: byParty, verbose: false }, transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" },
    includeReassignments: { filtersByParty: byParty, verbose: false },
    includeTopologyEvents: { includeParticipantAuthorizationEvents: { parties } },
  };
  try {
    const body = (await client.post("/v2/updates/update-by-id", { updateId, updateFormat })) as {
      update: { Transaction?: { value: { events: Record<string, unknown>[] } } };
    };
    const transaction = body.update.Transaction;
    assert.ok(transaction, `update ${updateId} is a transaction`);
    return transaction.value.events;
  } catch (error) {
    if (error instanceof SandtableError && error.code === "UPDATE_NOT_FOUND") return null;
    throw error;
  }
}

async function updateAsUntilFound(user: string, updateId: string): Promise<Record<string, unknown>[]> {
  const events = await until(`${user} to see update ${updateId}`, async () => (await updateAs(user, updateId)) ?? undefined, SETTLE_MS);
  return events;
}

function kindsOf(events: Record<string, unknown>[]): string[] {
  return events.map((event) => Object.keys(event)[0] ?? "?");
}

function eventOf(events: Record<string, unknown>[], kind: string): Record<string, unknown>[] {
  return events.map((event) => event[kind]).filter((inner): inner is Record<string, unknown> => inner !== null && typeof inner === "object");
}

// ---- Sandtable's privacy view -----------------------------------------------------------------

function cellsOf(row: PrivacyRow): Record<string, VisibilityCell> {
  return Object.fromEntries(row.cells.map((cell) => [cell.unit, cell.cell]));
}

function describeRow(row: PrivacyRow): string {
  return row.cells
    .map((cell) => `${cell.unit}: ${presentCell(cell.cell).label} (${cell.events.map((event) => `${event.kind} ${event.templateId}`).join(", ")})`)
    .join("; ");
}

// Asks for the row until no cell is unknown or the time is up, and returns the last row either way.
async function privacyOf(updateId: string): Promise<PrivacyRow> {
  assert.ok(daemon, "sandtable open printed Sandtable's address with its token, so the privacy view can be asked");
  const client = daemon;
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const row = await client.call(ledgerRoutes.privacy, { params: { updateId } });
    if (row.cells.every((cell) => cell.cell.kind !== "unknown") || Date.now() > deadline) return row;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function svUnit(row: PrivacyRow): string {
  const sv = row.cells.find((cell) => cell.kind === "sv");
  assert.ok(sv, "the SV's participant has a column");
  return sv.unit;
}

// ---- The tests --------------------------------------------------------------------------------

test("sandtable open --yes serves the hello app, connected to both validators", async () => {
  assert.equal(sandtable.app.id, "hello");
  assert.equal(sandtable.app.title, "Hello, Canton");
  assert.equal(sandtable.network, NETWORK);
  assert.deepEqual(sandtable.units.map((unit) => unit.id).sort(), ["bank-a", "bank-b"]);
  const users = Object.fromEntries(sandtable.users.map((user) => [user.id, user]));
  assert.deepEqual(users["issuer-app"], { id: "issuer-app", unit: "bank-a", primaryParty: "issuer", actAs: ["issuer"], readAs: [] });
  assert.deepEqual(users["alice-app"], { id: "alice-app", unit: "bank-a", primaryParty: "alice", actAs: ["alice"], readAs: [] });
  assert.deepEqual(users["bob-app"], { id: "bob-app", unit: "bank-b", primaryParty: "bob", actAs: ["bob"], readAs: [] });
  for (const id of Object.values(party)) assert.match(id, /::1220[0-9a-f]+$/);

  // app.json holds no secret: no token, and nothing shaped like a JWT.
  const raw = await (await fetch(`${appUrl}/sandtable/app.json`)).text();
  assert.doesNotMatch(raw, /"[^"]*token[^"]*"\s*:/i);
  assert.doesNotMatch(raw, /eyJ[\w-]{8,}\.[\w-]{8,}/);

  // The UI's own files, from the example's folder.
  const page = await fetch(`${appUrl}/`);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), await readFile(join(exampleDir, "ui", "index.html"), "utf8"));
  const module = await fetch(`${appUrl}/sandtable.js`);
  assert.equal(await module.text(), await readFile(join(ctx.root, "examples", "template", "ui", "sandtable.js"), "utf8"));

  // Every user's ledger end, through the gateway, as each user.
  for (const user of ["issuer-app", "alice-app", "bob-app"])
    assert.ok(Number.isInteger(await clientOf(user).ledgerEnd()), `${user} reads its validator's ledger end`);
});

test("the gateway refuses validators, users, and files the app does not declare", async () => {
  const global = await fetch(`${appUrl}/sandtable/ledger/global/alice-app/v2/state/ledger-end`);
  assert.equal(global.status, 404, "the SV's participant is not one of the app's units");
  assert.equal(typeof ((await global.json()) as { error?: { message?: unknown } }).error?.message, "string");

  const admin = await fetch(`${appUrl}/sandtable/ledger/bank-a/ledger-api-user/v2/users`);
  assert.equal(admin.status, 403, "the participant admin is not one of the app's users");
  assert.equal(typeof ((await admin.json()) as { error?: { message?: unknown } }).error?.message, "string");

  // A path that climbs out of ui/ is refused. Sent raw, since fetch would resolve the dots itself.
  const outside = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL(appUrl);
    const req = request({ host: url.hostname, port: url.port, path: "/../sandtable.json", method: "GET" }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
  assert.doesNotMatch(outside.body, /"apiVersion"/, "the spec is not served");
});

test("1. the issuer gives alice a token, and bank-b holds no event of it", async () => {
  const issued = await clientOf("issuer-app").create(TOKEN, { issuer: party.issuer, owner: party.alice, description: `qual ${run}` });
  tx.issue = issued.updateId;
  tx.token = issued.contractId;
  assert.deepEqual(kindsOf(issued.transaction.events), ["CreatedEvent"]);

  const alices = await contractsOf("alice-app");
  const token = alices.find((contract) => contract.contractId === tx.token);
  assert.ok(token, "alice holds the token");
  assert.equal(token.template, "Hello:Token");
  assert.deepEqual(token.payload, { issuer: party.issuer, owner: party.alice, description: `qual ${run}` });
  assert.deepEqual(token.signatories, [party.issuer]);
  assert.deepEqual(token.observers, [party.alice]);

  const row = await privacyOf(tx.issue);
  const cells = cellsOf(row);
  const detail = describeRow(row);
  assert.equal(cells["bank-a"]?.kind, "sees", detail);
  assert.ok(cells["bank-a"]?.kind === "sees" && cells["bank-a"].parties.includes(party.alice) && cells["bank-a"].parties.includes(party.issuer), detail);
  assert.deepEqual(cells["bank-b"], { kind: "no-events" }, detail);
  assert.deepEqual(cells[svUnit(row)], { kind: "no-events" }, detail);

  // bank-b has reached the transaction's record time and holds nothing of it for bob.
  assert.equal(await updateAs("bob-app", tx.issue), null, "bob's validator has no such update for bob");
  assert.ok(!(await contractsOf("bob-app")).some((contract) => contract.contractId === tx.token), "bob does not hold alice's token");
});

test("2. alice offers it to bob: bank-b sees the offer's creation, not the token or the exercise", async () => {
  assert.ok(tx.token, "step 1 ran");
  const offered = await clientOf("alice-app").exercise(TOKEN, tx.token, "Offer", { newOwner: party.bob });
  tx.offer = offered.updateId;
  assert.equal(typeof offered.exerciseResult, "string", "Offer answers the offer's contract id");
  tx.offerId = offered.exerciseResult as string;

  // alice's view: the consuming exercise on her token, with the offer's creation under it.
  const exercised = eventOf(offered.transaction.events, "ExercisedEvent");
  assert.equal(exercised.length, 1);
  assert.equal(exercised[0]?.choice, "Offer");
  assert.equal(exercised[0]?.consuming, true);
  const created = eventOf(offered.transaction.events, "CreatedEvent");
  assert.deepEqual(
    created.map((event) => event.contractId),
    [tx.offerId],
  );

  const alices = await contractsOf("alice-app");
  assert.ok(!alices.some((contract) => contract.contractId === tx.token), "alice's token is archived");
  assert.ok(
    alices.some((contract) => contract.contractId === tx.offerId),
    "alice holds the offer",
  );

  const bobs = await contractsUntil("bob-app", (contracts) => contracts.some((contract) => contract.contractId === tx.offerId));
  const offer = bobs.find((contract) => contract.contractId === tx.offerId);
  assert.ok(offer, "bob holds the offer");
  assert.equal(offer.template, "Hello:TransferOffer");
  assert.deepEqual(offer.payload, { token: { issuer: party.issuer, owner: party.alice, description: `qual ${run}` }, newOwner: party.bob });
  assert.deepEqual([...offer.signatories].sort(), [party.issuer, party.alice].sort());
  assert.deepEqual(offer.observers, [party.bob]);

  // bob's view of the same transaction: only the offer's creation.
  const bobsView = await updateAsUntilFound("bob-app", tx.offer);
  assert.deepEqual(kindsOf(bobsView), ["CreatedEvent"]);
  assert.equal(eventOf(bobsView, "CreatedEvent")[0]?.contractId, tx.offerId);

  const row = await privacyOf(tx.offer);
  const cells = cellsOf(row);
  const detail = describeRow(row);
  assert.equal(cells["bank-a"]?.kind, "sees", detail);
  assert.equal(cells["bank-b"]?.kind, "sees", detail);
  assert.deepEqual(cells[svUnit(row)], { kind: "no-events" }, detail);
  const bankB = row.cells.find((cell) => cell.unit === "bank-b");
  assert.deepEqual(
    bankB?.events.map((event) => event.kind),
    ["created"],
    detail,
  );
  const bankA = row.cells.find((cell) => cell.unit === "bank-a");
  assert.ok(
    bankA?.events.some((event) => event.kind === "exercised" && event.choice === "Offer"),
    detail,
  );
});

test("3. bob accepts: the token is his, signed by the issuer, witnessed by alice, and not hers", async () => {
  assert.ok(tx.offerId, "step 2 ran");
  const accepted = await clientOf("bob-app").exercise(OFFER, tx.offerId, "Accept");
  tx.accept = accepted.updateId;
  assert.equal(typeof accepted.exerciseResult, "string", "Accept answers the new token's contract id");
  tx.bobsToken = accepted.exerciseResult as string;
  assert.deepEqual(kindsOf(accepted.transaction.events), ["ExercisedEvent", "CreatedEvent"]);

  const bobs = await contractsOf("bob-app");
  const token = bobs.find((contract) => contract.contractId === tx.bobsToken);
  assert.ok(token, "bob holds the token");
  assert.deepEqual(token.payload, { issuer: party.issuer, owner: party.bob, description: `qual ${run}` });
  assert.deepEqual(token.signatories, [party.issuer]);
  assert.ok(!bobs.some((contract) => contract.contractId === tx.offerId), "the offer is archived");

  // The issuer, hosted on bank-a, signs bob's token: bank-a holds it for the issuer.
  const issuers = await contractsUntil("issuer-app", (contracts) => contracts.some((contract) => contract.contractId === tx.bobsToken));
  assert.ok(
    issuers.some((contract) => contract.contractId === tx.bobsToken),
    "the issuer holds bob's token",
  );

  // alice signed the offer, so she witnessed bob's token being created, but she does not hold it.
  const alicesView = await updateAsUntilFound("alice-app", tx.accept);
  assert.ok(
    eventOf(alicesView, "CreatedEvent").some((event) => event.contractId === tx.bobsToken),
    "alice's view of Accept has bob's token's creation",
  );
  const alices = await contractsUntil("alice-app", (contracts) => !contracts.some((contract) => contract.contractId === tx.offerId));
  assert.ok(!alices.some((contract) => contract.contractId === tx.offerId), "alice no longer holds the offer");
  assert.ok(!alices.some((contract) => contract.contractId === tx.bobsToken), "alice does not hold bob's token");

  const row = await privacyOf(tx.accept);
  const cells = cellsOf(row);
  const detail = describeRow(row);
  assert.equal(cells["bank-a"]?.kind, "sees", detail);
  assert.equal(cells["bank-b"]?.kind, "sees", detail);
  assert.deepEqual(cells[svUnit(row)], { kind: "no-events" }, detail);
  assert.ok(cells["bank-b"]?.kind === "sees" && cells["bank-b"].parties.includes(party.bob), detail);
});
