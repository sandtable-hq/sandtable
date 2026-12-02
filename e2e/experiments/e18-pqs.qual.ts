// Experiment E18 (PLAN.md section 18, phase A0): "PQS on a shared-layout participant: image,
// license, token auth". PQS is Digital Asset's Participant Query Store, which CN Quickstart's backend
// reads from. It decides how phase A5 runs PQS for an example: which image, whether anyone can pull
// it, whether Sandtable's tokens are enough, and what it needs from the network.
//
// Questions, in order:
//   1. image          which image and tag fit the stack's Canton, can it be pulled without credentials,
//                     how big, is it local
//   2. configuration  how PQS is configured: its participant, its own Postgres, parties, start
//   3. ingest         run live: PQS and a Postgres for it read bank-a as alice-app, and the hello
//                     Token contracts appear in PQS's database, those made before and after it started
//   4. auth           how PQS authenticates to the Ledger API, and whether Sandtable's static token
//                     for a seeded user is enough
//   5. license        what license PQS is under, and whether running it needs a key
//
// Questions 1, 2 and 4 are settled by the docs and the registry (e18-pqs.ts lists what was read
// before any live run); the live run adds what is local and what Sandtable's network does. Question 3
// needs the run, and so does the "needs a key" half of question 5.
//
// Starts, as throwaway containers removed at the end, with --pull never:
//   st-qual-a0-e18-pqs-db  the stack's own Postgres image (local whenever qual-a0 ran), 256 MB limit
//   st-qual-a0-e18-pqs     the PQS image for the stack's Canton version, 1024 MB limit, 512 MB heap
// The Postgres joins qual-a0's Docker network and PQS shares the Postgres container's network, so
// PQS reaches bank-a's Ledger API by the Canton host's container name and its Postgres on 127.0.0.1.
// With SANDTABLE_QUAL_PQS_VIA=host they stay off qual-a0's network and PQS reaches bank-a through
// host.docker.internal and the published port instead (what E16 asks about).
// Downloads: only when SANDTABLE_QUAL_PQS_PULL=1 and the PQS image is not local, that image, about
// 304 MB compressed for linux/arm64 (309 MB for amd64); the runbook asks before setting it. Without
// it and without the image, question 3 and the key half of question 5 are not answered.
// Writes to the ledger: three hello Tokens from issuer to alice on bank-a. About 5 to 10 minutes once
// qual-a0 is up, plus the pull.
//
// Run alone with SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e18-pqs.qual.ts,
// or with the others through npm run qualify -- experiments.
//
// Assumes, for what nothing has checked yet:
//   - PQS reads --pipeline-oauth-accesstoken and --pipeline-ledger-start from PQS_PIPELINE_OAUTH_ACCESSTOKEN
//     and PQS_PIPELINE_LEDGER_START, by the naming the 3.6.1 release notes show for
//     PQS_TARGET_POSTGRES_HOST. If not, PQS fails to authenticate or starts at the latest offset, the
//     log says so, and question 3 records it.
//   - PQS accepts a token without an expiry, as Sandtable's are. Quickstart's are the same shape.
//   - The validator listens inside the Canton host on the port it is published on
//     (units/validator/src/ports.ts), so the container name and the published port reach it.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createCommand, directTarget, jsonOf, ledgerCall, submitForTransaction } from "./ledger-wire.ts";
import { openA0Network, A0_NETWORK, A0_TEMPLATES, A0_UNITS, A0_USERS, type A0Network } from "./network.ts";
import {
  anonymousManifest,
  compressedSizes,
  containersWithLabels,
  execIn,
  imageInfo,
  isRunning,
  logsOf,
  memoryOf,
  networksOf,
  pullImage,
  readStack,
  removeThrowaway,
  runThrowaway,
  stackPostgresImage,
  throwawayName,
} from "./services-docker.ts";
import { couldNotAnswer, poll, runId, seconds, type QuestionResult } from "./services-http.ts";
import {
  contractIdsSql,
  PQS_COMMAND,
  PQS_COMPRESSED_MB,
  PQS_DOC_FACTS,
  PQS_ENV,
  PQS_SECRET_ENV,
  POSTGRES_SECRET_ENV,
  pqsEnv,
  pqsImage,
  postgresEnv,
  psqlCommand,
  psqlRows,
  readPqsLog,
  schemaOfCreatesSql,
} from "./e18-pqs.ts";

const EXPERIMENT = "E18";
const MINUTE = 60_000;
const run = runId();
const DB = throwawayName(EXPERIMENT, "pqs-db");
const PQS = throwawayName(EXPERIMENT, "pqs");
const DATABASE = "pqs";
const DB_USER = "pqs";
// PQS names a template <package>:<module>:<template>; the Ledger API's by-name id adds a leading #.
const TOKEN_FQN = A0_TEMPLATES.token.replace(/^#/, "");

let net: A0Network;
let image = "";
// What the live run found, for the questions after it.
const live: {
  ran: boolean;
  ingested: boolean | null;
  authFailed: boolean | null;
  licenseLines: string[];
  detail: string;
} = { ran: false, ingested: null, authFailed: null, licenseLines: [], detail: "not run yet" };

before(async () => {
  net = await openA0Network(EXPERIMENT);
  const stack = await readStack(net.suite.ctx.root, net.suite.ctx.stack, [net.projectDir]);
  image = pqsImage(stack.manifest.canton, process.env[PQS_ENV.image]);
});

after(async () => {
  await removeThrowaway(PQS);
  await removeThrowaway(DB);
  await net?.close();
});

function question(id: string, asked: string, body: () => Promise<QuestionResult>): void {
  test(`${id}: ${asked}`, async () => {
    let result: QuestionResult;
    try {
      result = await body();
    } catch (error) {
      result = couldNotAnswer(error);
    }
    await net.record({ question: id, asked, answer: result.answer, resolved: result.resolved, evidence: result.evidence });
    assert.ok(result.resolved, result.answer);
  });
}

// ---- 1. image -------------------------------------------------------------------------------

question("image", "Which PQS image and tag fit the stack's Canton, can it be pulled without credentials, and is it local?", async () => {
  const local = await imageInfo(image);
  const empty = await mkdtemp(join(tmpdir(), "st-e18-empty-docker-config-"));
  let manifest: Awaited<ReturnType<typeof anonymousManifest>>;
  try {
    manifest = await anonymousManifest(image, empty);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
  const sizes = manifest.readable ? compressedSizes(manifest.verbose) : {};
  return {
    resolved: true,
    answer:
      `The image is ${image}: PQS is published per Canton release, and each PQS minor supports its own Canton minor and the one before (${PQS_DOC_FACTS.compatibility.source}). ` +
      `${manifest.readable ? `Its manifest was read with no credentials at all, so anyone can pull it; compressed sizes ${JSON.stringify(sizes)}.` : `Its manifest could not be read without credentials now: ${manifest.detail}.`} ` +
      `It is ${local.local ? `local (${local.sizeMB ?? "?"} MB on disk)` : `not local, so running it needs a pull of about ${PQS_COMPRESSED_MB["linux/arm64"]} MB (arm64)`}. ` +
      `So A5 runs PQS from ${image.split(":")[0]} with the stack's Canton version as the tag, and declares the pull in the example's review step.`,
    evidence: {
      image,
      local,
      anonymousManifest: manifest.readable,
      compressedMB: sizes,
      docs: [PQS_DOC_FACTS.image, PQS_DOC_FACTS.pullable, PQS_DOC_FACTS.compatibility],
    },
  };
});

// ---- 2. configuration -----------------------------------------------------------------------

question("configuration", "How is PQS configured: its source participant, its own Postgres, which parties, where it starts?", async () => {
  const ledger = net.endpoint(A0_UNITS.a, "ledger-api").address;
  const example = pqsEnv({
    ledgerHost: "<participant host>",
    ledgerPort: Number(ledger.split(":").pop()),
    dbHost: "127.0.0.1",
    dbPort: 5432,
    database: DATABASE,
    dbUser: DB_USER,
  });
  return {
    resolved: true,
    answer:
      `${PQS_DOC_FACTS.configuration.fact}. It reads the gRPC Ledger API (bank-a publishes it at ${ledger}) and needs a Postgres of its own; CN Quickstart gives it a database in LocalNet's shared Postgres. ` +
      `So A5 can configure PQS entirely from the connection contract: the ledger-api endpoint of the unit, a token for a user, and a Postgres the example's Compose file brings.`,
    evidence: { variablesUsedHere: example, passedByName: PQS_SECRET_ENV, docs: [PQS_DOC_FACTS.configuration, PQS_DOC_FACTS.sharedSecret] },
  };
});

// ---- 3. ingest ------------------------------------------------------------------------------

async function sql(query: string): Promise<{ ok: boolean; rows: string[]; error: string }> {
  const result = await execIn(DB, psqlCommand(DB_USER, DATABASE, query), 30_000);
  return { ok: result.code === 0, rows: result.code === 0 ? psqlRows(result.stdout) : [], error: result.stderr.trim().slice(0, 300) };
}

// Where PQS reaches bank-a's Ledger API, and which network its Postgres joins.
async function placement(): Promise<{ network: string | null; ledgerHost: string; ledgerPort: number; via: string }> {
  const published = Number(net.endpoint(A0_UNITS.a, "ledger-api").address.split(":").pop());
  if (process.env[PQS_ENV.via] === "host") return { network: null, ledgerHost: "host.docker.internal", ledgerPort: published, via: "host.docker.internal" };
  const [canton] = await containersWithLabels({ "sandtable.network": A0_NETWORK, "com.docker.compose.service": "canton" });
  if (canton === undefined) throw new Error(`no running Canton host labeled sandtable.network=${A0_NETWORK}`);
  const networks = await networksOf(canton);
  const network = networks.find((name) => name.startsWith(`st-${A0_NETWORK}`)) ?? networks[0];
  if (network === undefined) throw new Error(`the Canton host ${canton} is on no Docker network`);
  return { network, ledgerHost: canton, ledgerPort: published, via: `the ${network} network` };
}

async function ingest(): Promise<QuestionResult> {
  const evidence: Record<string, unknown> = { image };
  let local = await imageInfo(image);
  if (!local.local) {
    if (process.env[PQS_ENV.pull] !== "1") {
      live.detail = `the image ${image} is not local and ${PQS_ENV.pull} is not 1`;
      return {
        resolved: false,
        answer: `Not run: ${live.detail}. Pulling it (about ${PQS_COMPRESSED_MB["linux/arm64"]} MB compressed for arm64) answers this; the runbook asks before it sets ${PQS_ENV.pull}=1.`,
        evidence,
      };
    }
    const pulled = await pullImage(image);
    evidence.pull = pulled;
    if (!pulled.ok) {
      live.detail = `pulling ${image} failed: ${pulled.detail}`;
      return {
        resolved: true,
        answer: `PQS could not be had: ${live.detail}. So A5 cannot run PQS from this image without credentials or another source.`,
        evidence,
      };
    }
    local = await imageInfo(image);
  }
  evidence.imageMB = local.sizeMB;
  const stack = await readStack(net.suite.ctx.root, net.suite.ctx.stack, [net.projectDir]);
  const postgres = stack.composeEnv === null ? null : stackPostgresImage(stack.composeEnv);
  if (postgres === null) {
    live.detail = "upstream's compose.env, which names the stack's Postgres image, is in neither qual-a0's folder nor the repository's cache";
    return { resolved: false, answer: `Not run: ${live.detail}.`, evidence };
  }
  if (!(await imageInfo(postgres)).local) {
    live.detail = `the stack's Postgres image ${postgres} is not local`;
    return { resolved: false, answer: `Not run: ${live.detail}.`, evidence };
  }
  evidence.postgresImage = postgres;

  const where = await placement();
  evidence.via = where.via;
  // The issuer creates Tokens for alice straight through bank-a's JSON Ledger API, with its token.
  const parties = net.unit(A0_UNITS.a).parties;
  const issuer = parties["issuer"];
  const alice = parties["alice"];
  if (issuer === undefined || alice === undefined) throw new Error(`bank-a hosts no issuer or alice: ${Object.keys(parties).join(", ")}`);
  const asIssuer = directTarget(net.endpoint(A0_UNITS.a, "json-api").address, await net.token(A0_USERS.issuer, A0_UNITS.a));
  const mint = async (n: number): Promise<string> => {
    const answer = await ledgerCall(asIssuer, "/v2/commands/submit-and-wait-for-transaction", {
      body: submitForTransaction({
        commands: [createCommand(A0_TEMPLATES.token, { issuer, owner: alice, description: `E18 ${run} ${n}` })],
        commandId: `e18-${run}-${n}`,
        actAs: [issuer],
        userId: A0_USERS.issuer,
      }),
    });
    const events = ((jsonOf(answer.text) as { transaction?: { events?: unknown[] } } | undefined)?.transaction?.events ?? []) as {
      CreatedEvent?: { contractId?: string };
    }[];
    const created = events.find((event) => event.CreatedEvent?.contractId !== undefined)?.CreatedEvent?.contractId;
    if (created === undefined) throw new Error(`the issuer's Token was not created: ${answer.status} ${answer.text.slice(0, 300)}`);
    return created;
  };

  // One contract before PQS starts, read only if it starts from the oldest offset.
  const expected = [await mint(1)];

  const password = randomBytes(18).toString("base64url");
  const db = await runThrowaway(
    {
      name: DB,
      experiment: EXPERIMENT,
      image: postgres,
      env: postgresEnv(DATABASE, DB_USER),
      secretEnv: POSTGRES_SECRET_ENV,
      ...(where.network ? { network: where.network } : {}),
      memoryMB: 256,
      autoRemove: false,
    },
    { POSTGRES_PASSWORD: password },
  );
  if (db.code !== 0) throw new Error(`the Postgres container did not start: ${db.stderr}`);
  // The image's entrypoint restarts the server once after initializing, so wait for two answers.
  const dbReady = await poll(async () => ((await sql("select 1")).ok ? true : undefined), { timeoutMs: MINUTE, intervalMs: 1000 });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await poll(async () => ((await sql("select 1")).ok ? true : undefined), { timeoutMs: MINUTE, intervalMs: 1000 });
  evidence.postgresReadyMs = dbReady.value ? dbReady.ms : null;

  const started = Date.now();
  const pqs = await runThrowaway(
    {
      name: PQS,
      experiment: EXPERIMENT,
      image,
      env: pqsEnv({ ledgerHost: where.ledgerHost, ledgerPort: where.ledgerPort, dbHost: "127.0.0.1", dbPort: 5432, database: DATABASE, dbUser: DB_USER }),
      secretEnv: PQS_SECRET_ENV,
      network: `container:${DB}`,
      memoryMB: 1024,
      command: PQS_COMMAND,
      autoRemove: false,
    },
    { PQS_PIPELINE_OAUTH_ACCESSTOKEN: await net.token(A0_USERS.alice, A0_UNITS.a), PQS_TARGET_POSTGRES_PASSWORD: password },
  );
  if (pqs.code !== 0) throw new Error(`the PQS container did not start: ${pqs.stderr}`);
  live.ran = true;

  // PQS writes its SQL API when it starts. Stop waiting early if it exits.
  const schema = await poll(
    async () => {
      if (!(await isRunning(PQS))) throw new Error("PQS exited");
      const found = await sql(schemaOfCreatesSql());
      return found.ok && found.rows[0] ? found.rows[0] : undefined;
    },
    { timeoutMs: 4 * MINUTE, intervalMs: 3000 },
  );
  evidence.schemaReadyMs = schema.value ? Date.now() - started : null;
  evidence.schema = schema.value ?? null;

  let ingestedMs: number | null = null;
  let seenIds: string[] = [];
  if (schema.value) {
    expected.push(await mint(2), await mint(3));
    const createdAt = Date.now();
    const all = await poll(
      async () => {
        const found = await sql(contractIdsSql(schema.value as string, TOKEN_FQN));
        seenIds = found.rows;
        return expected.every((id) => found.rows.includes(id)) ? true : undefined;
      },
      { timeoutMs: 3 * MINUTE, intervalMs: 2000 },
    );
    ingestedMs = all.value ? Date.now() - createdAt : null;
  }
  evidence.memory = await memoryOf([PQS, DB]);
  const log = await logsOf(PQS, 400);
  const read = readPqsLog(log);
  live.authFailed = read.authFailed;
  live.licenseLines = read.licenseLines;
  live.ingested = ingestedMs !== null;
  evidence.found = { expected: expected.length, seen: expected.filter((id) => seenIds.includes(id)).length, beforeStart: seenIds.includes(expected[0] ?? "") };
  evidence.log = { authFailed: read.authFailed, licenseLines: read.licenseLines, errorLines: read.errorLines, tail: log.split("\n").slice(-15) };
  evidence.removed = { pqs: await removeThrowaway(PQS), db: await removeThrowaway(DB) };
  live.detail =
    ingestedMs !== null ? "it ingested" : schema.value ? "it started but did not ingest every contract" : "it did not get as far as writing its schema";

  return {
    resolved: true,
    answer:
      `PQS ${image.split("/").pop()} ran beside qual-a0 (reaching bank-a through ${where.via}) with a static token for alice-app and its own Postgres. ` +
      (ingestedMs !== null
        ? `Its SQL API appeared after ${seconds(evidence.schemaReadyMs as number)}, and all ${expected.length} hello Tokens, including the one made before it started, were in its database ${seconds(ingestedMs)} after the last was created. `
        : `${live.detail}: ${expected.filter((id) => seenIds.includes(id)).length} of ${expected.length} Tokens seen${read.authFailed ? ", and its log shows an authentication failure" : ""}. `) +
      `Memory: ${JSON.stringify(evidence.memory)}. ` +
      (ingestedMs !== null
        ? "So A5 can run PQS for an example against a shared-layout participant with nothing but the connection contract and a token."
        : "So A5 cannot yet count on PQS here; see the log in the evidence."),
    evidence,
  };
}

question("ingest", "Does PQS, run beside qual-a0 with Sandtable's token for alice-app, ingest the hello Token contracts on bank-a?", async () => {
  try {
    return await ingest();
  } catch (error) {
    // The questions after this one say why they could not be checked live.
    live.detail = `the run failed: ${error instanceof Error ? error.message : String(error)}`;
    throw error;
  }
});

// ---- 4. auth --------------------------------------------------------------------------------

question("auth", "How does PQS authenticate to a participant's Ledger API, and is Sandtable's token for a seeded user enough?", async () => {
  const liveSays = !live.ran
    ? `Not checked live (${live.detail}).`
    : live.ingested
      ? "Checked live: a static Sandtable token for alice-app (HS256, secret unsafe, the network's audience, no expiry) was enough."
      : `Checked live: PQS ran but did not ingest${live.authFailed ? ", and its log shows an authentication failure" : ""}.`;
  return {
    resolved: true,
    answer:
      `${PQS_DOC_FACTS.auth.fact}. In shared-secret mode CN Quickstart gives PQS a static HS256 token for a read-only user. ${liveSays} ` +
      `So A5 passes PQS a token from POST /api/tokens for a user the example's seed declares, through PQS_PIPELINE_OAUTH_ACCESSTOKEN or a HOCON file, never on a command line.`,
    evidence: { docs: [PQS_DOC_FACTS.auth, PQS_DOC_FACTS.sharedSecret], live: { ran: live.ran, ingested: live.ingested, authFailed: live.authFailed } },
  };
});

// ---- 5. license -----------------------------------------------------------------------------

question("license", "What license is PQS under, and does running it need a key?", async () => {
  const key = !live.ran ? null : live.ingested === true && live.licenseLines.length === 0;
  return {
    resolved: key !== null,
    answer:
      `${PQS_DOC_FACTS.license.fact}. ` +
      (key === null
        ? `Whether it runs without a key was not checked live (${live.detail}).`
        : key
          ? "Live, it ran and ingested with no key and logged nothing about a license, so running it needs no key."
          : `Live, it did not run cleanly: ${live.licenseLines.length > 0 ? `its log mentions a license: ${live.licenseLines.join(" | ")}` : "see question ingest"}.`) +
      " The terms it is distributed under are not settled by any page read; A5 should ask Digital Asset before Sandtable pulls PQS for people by default.",
    evidence: { docs: PQS_DOC_FACTS.license, live: { ran: live.ran, ingested: live.ingested, licenseLines: live.licenseLines } },
  };
});
