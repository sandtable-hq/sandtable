// Experiment E20 (PLAN.md section 18, phase A0): reading command completions, and with which rights.
// It matters for phase A3's call log, which records each call an app's gateway passes on and wants
// each command's outcome, and for clients that submit asynchronously and want to know what happened.
//
// On bank-a, alice-app (actAs alice) submits commands as alice: one that commits (submit-and-wait),
// the same command id again (a duplicate), an Offer whose Daml assertion fails, and two concurrent
// Offers of one Token (one of them should lose). Then six users read alice's completions, each
// through every way the JSON Ledger API offers:
//   - alice-app itself, the submitter
//   - e20-<run>-actor, another user with actAs alice
//   - e20-<run>-reader, a user with only readAs alice
//   - e20-<run>-none, a user with no rights
//   - ledger-api-user, the participant admin (ADMIN_USER in packages/model)
//   - st-reader, Sandtable's own reader with readAs any party (READER_USER)
// The three e20 users are made through the daemon's permissions routes (features/permissions), as
// Sandtable makes users, and are left in place afterwards: they hold no right beyond alice's, and a
// later run makes its own.
//
// Questions, one test and one finding each:
//   command-completions   POST /v2/commands/command-completions (GetCompletions), for alice and for
//                         every party: who sees which completions
//   completions-by-user   the deprecated POST /v2/commands/completions (CompletionStream), as each
//                         user itself and naming alice-app
//   websocket             the same two endpoints over WebSocket
//   rejected              what a rejected command's completion carries, and which refusals have one
//   offsets               begin and end: is beginExclusive exclusive, is a completion's offset its
//                         transaction's, when does a list end, and past the ledger end
//   retention             how long completions are kept: pruning and the deduplication period
//   grpc                  whether the gRPC CommandCompletionService was asked, and why not
//
// What it starts and changes: nothing beyond qual-a0, three users on bank-a, and two Tokens of
// alice's, one of which alice offers to bob. About 3 minutes once qual-a0 is up.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e20-completions.qual.ts
// or with the others: npm run qualify -- experiments.
//
// Sources: the JSON Ledger API OpenAPI document (version 3.7.5, a patch newer than the stack) on
// docs.canton.network: GetCompletionsRequest ("Only Ledger API users with CanReadAsAnyParty permission
// allowed to provide no parties"), CompletionStreamRequest (userId "Required unless authentication is
// used with a user token. In that case, the token's user-id will be used"), Completion, and
// GetLatestPrunedOffsetsResponse; the AsyncAPI pages (/reference/json-api-asyncapi-reference) for the
// two completion channels; command_completion_service.proto at Canton tag v3.7.4 on GitHub
// (GetCompletions added in 3.5.7, CompletionStream deprecated); Endpoints.scala at that tag (list
// endpoints take ?limit and ?stream_idle_timeout_ms, wait 0.5 s for an open-ended stream by default,
// and answer 413 past 200 elements); upstream LocalNet's conf/canton/app.conf in the pinned files
// (init.ledger-api.max-deduplication-duration = 30s; no pruning is configured); docs.canton.network
// /sdks-tools/api-reference/json-api (the JSON API issues each request to the Ledger API with the
// caller's token). packages/canton-client speaks gRPC only to the Admin API.
//
// Assumes, where nothing has checked it yet:
//   - two Offers of one Token submitted together both pass interpretation, so one of them is rejected
//     after sequencing and has a rejected completion; if the node refuses the second at once
//     instead, the rejected finding says so
//   - a new user's rights apply to its first request; the reads come seconds after the users are made

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ADMIN_USER, READER_USER } from "@sandtable/model";
import { permissionsRoutes, type RightView } from "@sandtable/feature-permissions/shared";
import {
  describeRead,
  matrixSentence,
  meaning,
  rejectedAnswer,
  seenIn,
  seenInMessages,
  succeeded,
  whoSees,
  type ReadResult,
  type Subject,
  type SyncAnswer,
} from "./e20-completions.ts";
import {
  classifyItem,
  completionStreamRequest,
  completionsIn,
  completionsRequest,
  createCommand,
  directTarget,
  eventFormat,
  exerciseCommand,
  jsCommands,
  jsonOf,
  ledgerCall,
  ledgerErrorOf,
  listItems,
  submitForTransaction,
  type HttpAnswer,
  type LedgerTarget,
} from "./ledger-wire.ts";
import { A0_TEMPLATES, A0_UNITS, A0_USERS, openA0Network, type A0Network } from "./network.ts";
import { openWebSocket, WsRefused } from "./ws-client.ts";

const UNIT = A0_UNITS.a;
const TOKEN = A0_TEMPLATES.token;
const SUBMITTER = A0_USERS.alice;
const run = Date.now().toString(36);
const ids = { ok: `e20-${run}-ok`, bad: `e20-${run}-bad`, race1: `e20-${run}-race-1`, race2: `e20-${run}-race-2` };
const OURS: Readonly<Record<string, string>> = { ok: ids.ok, bad: ids.bad, "race-1": ids.race1, "race-2": ids.race2 };
const made = { actor: `e20-${run}-actor`, reader: `e20-${run}-reader`, none: `e20-${run}-none` };
const LIST_IDLE_MS = 2000;
const WS_READ_MS = 5000;

const READS = {
  getCompletions: "GetCompletions list for alice",
  getCompletionsAll: "GetCompletions list for every party",
  streamOwn: "deprecated CompletionStream list as the user itself",
  streamNaming: "deprecated CompletionStream list naming alice-app",
  wsGetCompletions: "GetCompletions WebSocket for alice",
  wsStreamNaming: "deprecated CompletionStream WebSocket naming alice-app",
} as const;

let net: A0Network;
const party = { alice: "", bob: "", issuer: "" };
const targets: Record<string, LedgerTarget> = {};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const codeOf = (answer: HttpAnswer): string | null => ledgerErrorOf(jsonOf(answer.text))?.code ?? null;

async function answerWith(question: string, asked: string, work: () => Promise<{ answer: string; evidence: unknown }>): Promise<void> {
  let found: { answer: string; evidence: unknown };
  try {
    found = await work();
  } catch (error) {
    await net?.record({ question, asked, answer: `Not answered: ${messageOf(error)}`, resolved: false });
    throw error;
  }
  await net.record({ question, asked, answer: found.answer, resolved: true, evidence: found.evidence });
}

const targetOf = (user: string): LedgerTarget => {
  const target = targets[user];
  if (target === undefined) throw new Error(`no token for ${user}`);
  return target;
};

async function ledgerEnd(user: string): Promise<number> {
  const answer = await ledgerCall(targetOf(user), "/v2/state/ledger-end");
  const offset = (jsonOf(answer.text) as { offset?: unknown } | undefined)?.offset;
  if (answer.status !== 200 || typeof offset !== "number")
    throw new Error(`GET /v2/state/ledger-end as ${user} answered ${answer.status}: ${answer.text.slice(0, 200)}`);
  return offset;
}

before(async () => {
  net = await openA0Network("E20");
  const bankA = net.unit(UNIT);
  const bankB = net.unit(A0_UNITS.b);
  party.alice = bankA.parties["alice"] ?? "";
  party.issuer = bankA.parties["issuer"] ?? "";
  party.bob = bankB.parties["bob"] ?? "";
  if (party.alice === "" || party.issuer === "" || party.bob === "")
    throw new Error(`the hello seed's parties are not all allocated: ${JSON.stringify(party)}`);
});

after(async () => {
  await net?.close();
});

// ---- Setting up: users, Tokens, and the commands whose completions are read -------------------

interface Prepared {
  subjects: Subject[];
  begin: number;
  ok: { updateId: string; completionOffset: number; updateOffset: number | null };
  sync: SyncAnswer[];
  waitedMs: number;
}

let preparing: Promise<Prepared> | null = null;

function prepared(): Promise<Prepared> {
  preparing ??= prepare();
  return preparing;
}

function rightsText(view: RightView): string {
  return "party" in view.right ? `${view.right.kind} ${view.alias ?? `${view.right.party.slice(0, 12)}…`}` : view.right.kind;
}

async function syncAnswer(label: string, path: string, answer: HttpAnswer): Promise<SyncAnswer> {
  const error = ledgerErrorOf(jsonOf(answer.text));
  return { label, path, status: answer.status, code: error?.code ?? null, cause: (error?.cause ?? (answer.status >= 400 ? answer.text : "")).slice(0, 300) };
}

async function prepare(): Promise<Prepared> {
  const client = net.suite.daemon.client;
  const jsonApi = net.endpoint(UNIT, "json-api").address;

  await client.call(permissionsRoutes.createUser, { body: { id: made.actor, on: UNIT, rights: ["actAs:alice"] } });
  await client.call(permissionsRoutes.createUser, { body: { id: made.reader, on: UNIT, rights: ["readAs:alice"] } });
  await client.call(permissionsRoutes.createUser, { body: { id: made.none, on: UNIT } });
  const listed = await client.call(permissionsRoutes.users, { query: { unit: UNIT } });
  const unitUsers = listed.units.find((unit) => unit.unit === UNIT);
  const rightsOf = (user: string): string => {
    if (unitUsers === undefined || unitUsers.status !== "ok") return "rights unknown";
    const view = unitUsers.users.find((item) => item.id === user);
    if (view === undefined) return "not on the node";
    return view.rights.length === 0 ? "no rights" : view.rights.map(rightsText).join(", ");
  };
  const subjects: Subject[] = [
    { id: SUBMITTER, role: "the submitter", rights: rightsOf(SUBMITTER) },
    { id: made.actor, role: "another user acting as alice", rights: rightsOf(made.actor) },
    { id: made.reader, role: "a user reading as alice", rights: rightsOf(made.reader) },
    { id: made.none, role: "a user with no rights", rights: rightsOf(made.none) },
    { id: ADMIN_USER, role: "the participant admin", rights: rightsOf(ADMIN_USER) },
    { id: READER_USER, role: "Sandtable's reader", rights: rightsOf(READER_USER) },
  ];
  for (const subject of [...subjects.map((item) => item.id), A0_USERS.issuer]) targets[subject] = directTarget(jsonApi, await net.token(subject, UNIT));

  // Two Tokens for alice, from the issuer.
  const issued = await ledgerCall(targetOf(A0_USERS.issuer), "/v2/commands/submit-and-wait-for-transaction", {
    body: submitForTransaction({
      commands: ["a", "b"].map((name) => createCommand(TOKEN, { issuer: party.issuer, owner: party.alice, description: `e20 ${run} ${name}` })),
      commandId: `e20-${run}-issue`,
      actAs: [party.issuer],
      userId: A0_USERS.issuer,
    }),
  });
  const events = ((jsonOf(issued.text) as { transaction?: { events?: unknown[] } } | undefined)?.transaction?.events ?? []) as {
    CreatedEvent?: { contractId?: string; createArgument?: { description?: string } };
  }[];
  const tokenOf = (name: string): string => {
    const found = events.find((event) => event.CreatedEvent?.createArgument?.description === `e20 ${run} ${name}`)?.CreatedEvent?.contractId;
    if (found === undefined) throw new Error(`the issuer's Tokens were not created: ${issued.status} ${issued.text.slice(0, 300)}`);
    return found;
  };
  const tokenA = tokenOf("a");
  const tokenB = tokenOf("b");

  const begin = await ledgerEnd(ADMIN_USER);
  const offer = (contractId: string, newOwner: string, commandId: string): unknown =>
    jsCommands({ commands: [exerciseCommand(TOKEN, contractId, "Offer", { newOwner })], commandId, actAs: [party.alice], userId: SUBMITTER });

  const sync: SyncAnswer[] = [];
  const okAnswer = await ledgerCall(targetOf(SUBMITTER), "/v2/commands/submit-and-wait", { body: offer(tokenA, party.bob, ids.ok) });
  sync.push(await syncAnswer("ok", "/v2/commands/submit-and-wait", okAnswer));
  const okBody = jsonOf(okAnswer.text) as { updateId?: unknown; completionOffset?: unknown } | undefined;
  if (okAnswer.status !== 200 || typeof okBody?.updateId !== "string" || typeof okBody.completionOffset !== "number")
    throw new Error(`alice-app's Offer did not commit: ${okAnswer.status} ${okAnswer.text.slice(0, 300)}`);
  sync.push(
    await syncAnswer(
      "duplicate",
      "/v2/commands/async/submit",
      await ledgerCall(targetOf(SUBMITTER), "/v2/commands/async/submit", { body: offer(tokenA, party.bob, ids.ok) }),
    ),
  );
  sync.push(
    await syncAnswer(
      "bad",
      "/v2/commands/async/submit",
      await ledgerCall(targetOf(SUBMITTER), "/v2/commands/async/submit", { body: offer(tokenB, party.alice, ids.bad) }),
    ),
  );
  const [race1, race2] = await Promise.all([
    ledgerCall(targetOf(SUBMITTER), "/v2/commands/async/submit", { body: offer(tokenB, party.bob, ids.race1) }),
    ledgerCall(targetOf(SUBMITTER), "/v2/commands/async/submit", { body: offer(tokenB, party.bob, ids.race2) }),
  ]);
  sync.push(await syncAnswer("race-1", "/v2/commands/async/submit", race1));
  sync.push(await syncAnswer("race-2", "/v2/commands/async/submit", race2));

  // Waits until every accepted submission has its completion, the duplicate's included.
  const expected = (seen: ReadResult["seen"]): boolean =>
    sync.every((answer) => {
      if (answer.status < 200 || answer.status >= 300) return true;
      if (answer.label === "duplicate") return (seen["ok"] ?? []).length >= 2;
      return (seen[answer.label] ?? []).length >= 1;
    });
  const started = Date.now();
  for (;;) {
    const read = await listRead(SUBMITTER, READS.getCompletions, "/v2/commands/command-completions", completionsRequest([party.alice], begin));
    if (expected(read.seen) || Date.now() - started > 60_000) break;
    await sleep(2000);
  }

  // The transaction's own offset, read by id.
  const byId = await ledgerCall(targetOf(SUBMITTER), "/v2/updates/update-by-id", {
    body: {
      updateId: okBody.updateId,
      updateFormat: {
        includeTransactions: { eventFormat: eventFormat([party.alice]), transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" },
      },
    },
  });
  const updateOffset = (jsonOf(byId.text) as { update?: { Transaction?: { value?: { offset?: unknown } } } } | undefined)?.update?.Transaction?.value?.offset;
  return {
    subjects,
    begin,
    ok: { updateId: okBody.updateId, completionOffset: okBody.completionOffset, updateOffset: typeof updateOffset === "number" ? updateOffset : null },
    sync,
    waitedMs: Date.now() - started,
  };
}

// ---- Reading completions ------------------------------------------------------------------------

async function listRead(
  subject: string,
  read: string,
  path: string,
  body: unknown,
  query = `?stream_idle_timeout_ms=${LIST_IDLE_MS}`,
): Promise<ReadResult & { ms: number }> {
  const answer = await ledgerCall(targetOf(subject), `${path}${query}`, { body });
  if (answer.status !== 200)
    return { subject, read, status: answer.status, error: codeOf(answer) ?? answer.text.slice(0, 120), seen: {}, others: 0, kinds: {}, ms: answer.ms };
  const items = listItems(answer.text);
  if (items === null)
    return { subject, read, status: answer.status, error: `not a list: ${answer.text.slice(0, 120)}`, seen: {}, others: 0, kinds: {}, ms: answer.ms };
  return { subject, read, status: answer.status, error: null, ...seenIn(items, OURS), ms: answer.ms };
}

async function wsRead(subject: string, read: string, path: string, body: unknown): Promise<ReadResult & { checkpoints: number[]; open: boolean }> {
  const target = targetOf(subject);
  try {
    const ws = await openWebSocket({ url: `${target.base}${path}`, protocols: target.wsProtocols });
    ws.send(JSON.stringify(body));
    await sleep(WS_READ_MS);
    const open = ws.isOpen;
    const texts = ws.messages.map((message) => message.text);
    await ws.close(1000, "done", 5000);
    const items = texts.map((text) => classifyItem(text));
    const error = items.find((item) => item.kind === "error");
    const checkpoints = items.flatMap((item) => (item.kind === "checkpoint" && item.offset !== null ? [item.offset] : []));
    return {
      subject,
      read,
      status: 101,
      error: error?.kind === "error" ? error.error.code : null,
      ...seenInMessages(texts, OURS),
      checkpoints,
      open,
    };
  } catch (error) {
    return {
      subject,
      read,
      status: error instanceof WsRefused ? error.status : 0,
      error: error instanceof WsRefused ? (ledgerErrorOf(jsonOf(error.body))?.code ?? error.body.slice(0, 120)) : messageOf(error),
      seen: {},
      others: 0,
      kinds: {},
      checkpoints: [],
      open: false,
    };
  }
}

const roles = { submitter: SUBMITTER, reader: made.reader, anyReader: READER_USER, admin: ADMIN_USER };
const brief = (result: ReadResult): unknown => ({
  subject: result.subject,
  read: result.read,
  status: result.status,
  error: result.error,
  seen: result.seen,
  others: result.others,
  kinds: result.kinds,
});

test("command-completions: who sees which completions through GetCompletions", async () => {
  await answerWith(
    "command-completions",
    "Through POST /v2/commands/command-completions (GetCompletions), which completions of alice's commands does each user see: the submitter, another actAs user, a readAs user, a user with no rights, the participant admin, and Sandtable's reader? And who may ask for every party?",
    async () => {
      const setup = await prepared();
      const results = await Promise.all(
        setup.subjects.flatMap((subject) => [
          listRead(subject.id, READS.getCompletions, "/v2/commands/command-completions", completionsRequest([party.alice], setup.begin)),
          listRead(subject.id, READS.getCompletionsAll, "/v2/commands/command-completions", completionsRequest(null, setup.begin)),
        ]),
      );
      const all = whoSees(READS.getCompletionsAll, results);
      return {
        answer:
          `${matrixSentence(READS.getCompletions, setup.subjects, results)} ${matrixSentence(READS.getCompletionsAll, setup.subjects, results)} ` +
          `${meaning(READS.getCompletions, results, roles)} Asking for every party (no parties) was allowed for ${all.sees.concat(all.blind).join(", ") || "nobody"} and refused for ${all.refused.join(", ") || "nobody"}.`,
        evidence: { begin: setup.begin, commands: OURS, subjects: setup.subjects, results: results.map(brief) },
      };
    },
  );
});

test("completions-by-user: who sees which completions through the deprecated CompletionStream list", async () => {
  await answerWith(
    "completions-by-user",
    "Through the deprecated POST /v2/commands/completions (CompletionStream), which completions does each user see when it asks as itself, and when it names alice-app as the user?",
    async () => {
      const setup = await prepared();
      const results = await Promise.all(
        setup.subjects.flatMap((subject) => [
          listRead(subject.id, READS.streamOwn, "/v2/commands/completions", completionStreamRequest([party.alice], setup.begin, null)),
          listRead(subject.id, READS.streamNaming, "/v2/commands/completions", completionStreamRequest([party.alice], setup.begin, SUBMITTER)),
        ]),
      );
      const own = whoSees(READS.streamOwn, results);
      const naming = whoSees(READS.streamNaming, results);
      return {
        answer:
          `${matrixSentence(READS.streamOwn, setup.subjects, results)} ${matrixSentence(READS.streamNaming, setup.subjects, results)} ` +
          `Asking as itself, ${own.sees.join(", ") || "nobody"} saw the submitter's command; naming alice-app, ${naming.sees.join(", ") || "nobody"} did, and ${naming.refused.join(", ") || "nobody"} ${naming.refused.length === 1 ? "was" : "were"} refused. ` +
          (own.sees.length === 1 && own.sees[0] === SUBMITTER
            ? "So this endpoint is per user: a client sees its own commands' outcomes, and only a user allowed to name another can read someone else's. Sandtable should use GetCompletions, which the documents also recommend."
            : "So this endpoint does not keep to the submitting user as the documents suggest, and the evidence shows who saw what."),
        evidence: { begin: setup.begin, commands: OURS, results: results.map(brief) },
      };
    },
  );
});

let wsResults: (ReadResult & { checkpoints: number[]; open: boolean })[] = [];

test("websocket: the same over the two completion WebSockets", async () => {
  await answerWith(
    "websocket",
    "Over the /v2/commands/command-completions and /v2/commands/completions WebSockets, which completions does each user see?",
    async () => {
      const setup = await prepared();
      wsResults = await Promise.all(
        setup.subjects.flatMap((subject) => [
          wsRead(subject.id, READS.wsGetCompletions, "/v2/commands/command-completions", completionsRequest([party.alice], setup.begin)),
          wsRead(subject.id, READS.wsStreamNaming, "/v2/commands/completions", completionStreamRequest([party.alice], setup.begin, SUBMITTER)),
        ]),
      );
      const lists = await Promise.all(
        setup.subjects.map((subject) =>
          listRead(subject.id, READS.getCompletions, "/v2/commands/command-completions", completionsRequest([party.alice], setup.begin)),
        ),
      );
      const agrees = setup.subjects.every((subject) => {
        const ws = wsResults.find((item) => item.subject === subject.id && item.read === READS.wsGetCompletions);
        const list = lists.find((item) => item.subject === subject.id);
        return (
          ws !== undefined &&
          list !== undefined &&
          (ws.error === null) === (list.error === null) &&
          Object.keys(ws.seen).sort().join() === Object.keys(list.seen).sort().join()
        );
      });
      return {
        answer:
          `${matrixSentence(READS.wsGetCompletions, setup.subjects, wsResults)} ${matrixSentence(READS.wsStreamNaming, setup.subjects, wsResults)} ` +
          `${agrees ? "Each user saw over the GetCompletions WebSocket what it saw through the list." : "The GetCompletions WebSocket and list disagreed for some user; the evidence has both."} ` +
          `A refused WebSocket ${wsResults.some((item) => item.status === 101 && item.error !== null) ? "opened and then sent the error as a message" : "was refused at the handshake or not at all"}. ` +
          `${meaning(READS.wsGetCompletions, wsResults, roles)}`,
        evidence: {
          begin: setup.begin,
          results: wsResults.map((result) => ({ ...(brief(result) as object), checkpoints: result.checkpoints.length, stillOpen: result.open })),
        },
      };
    },
  );
});

test("rejected: what a rejected command's completion carries", async () => {
  await answerWith(
    "rejected",
    "What does a rejected command's completion carry (status code, message, details), and which refusals produce a completion at all?",
    async () => {
      const setup = await prepared();
      const submitter = await listRead(SUBMITTER, READS.getCompletions, "/v2/commands/command-completions", completionsRequest([party.alice], setup.begin));
      const answer = await ledgerCall(targetOf(SUBMITTER), `/v2/commands/command-completions?stream_idle_timeout_ms=${LIST_IDLE_MS}`, {
        body: completionsRequest([party.alice], setup.begin),
      });
      const ours = new Set(Object.values(OURS));
      const rejected = completionsIn(listItems(answer.text) ?? [])
        .filter((item) => ours.has(item.commandId) && item.status !== null && item.status.code !== 0)
        .map((item) => ({
          commandId: item.commandId,
          offset: item.offset,
          updateId: item.updateId,
          status: item.status,
          userId: item.userId,
          actAs: item.actAs.length,
          deduplication: item.deduplication,
          recordTime: item.recordTime,
        }));
      return {
        answer: rejectedAnswer(setup.sync, submitter),
        evidence: { sync: setup.sync, waitedForCompletionsMs: setup.waitedMs, submitterSaw: describeRead(submitter), rejected },
      };
    },
  );
});

test("offsets: begin and end of a completions read", async () => {
  await answerWith(
    "offsets",
    "What are the offset semantics of a completions read: is beginExclusive exclusive, is a completion's offset its transaction's, when does a list end, and what happens past the ledger end?",
    async () => {
      const setup = await prepared();
      const read = (begin: number, query = `?stream_idle_timeout_ms=${LIST_IDLE_MS}`): Promise<ReadResult & { ms: number }> =>
        listRead(SUBMITTER, "offsets", "/v2/commands/command-completions", completionsRequest([party.alice], begin), query);
      const whole = await read(setup.begin);
      const okOffset = (whole.seen["ok"] ?? []).find((item) => item.ok)?.offset ?? null;
      if (okOffset === null) throw new Error(`the submitter's own read did not include the committed command: ${describeRead(whole)}`);
      const before = await read(okOffset - 1);
      const at = await read(okOffset);
      const defaultWait = await read(setup.begin, "");
      const end = await ledgerEnd(SUBMITTER);
      const past = await ledgerCall(targetOf(SUBMITTER), `/v2/commands/command-completions?stream_idle_timeout_ms=${LIST_IDLE_MS}`, {
        body: completionsRequest([party.alice], end + 1_000_000),
      });
      const includesAt = (result: ReadResult): boolean => (result.seen["ok"] ?? []).some((item) => item.offset === okOffset);
      const exclusive = includesAt(before) && !includesAt(at);
      const sameOffset = setup.ok.completionOffset === okOffset && (setup.ok.updateOffset === null || setup.ok.updateOffset === okOffset);
      const ws = wsResults.find((item) => item.subject === SUBMITTER && item.read === READS.wsGetCompletions);
      const checkpoints = ws?.checkpoints ?? [];
      return {
        answer:
          `The committed command's completion is at offset ${okOffset}; submit-and-wait answered completionOffset ${setup.ok.completionOffset}, and the transaction's own offset is ${String(setup.ok.updateOffset)}. ` +
          `beginExclusive ${exclusive ? "is exclusive" : "did not behave as exclusive"}: from ${okOffset - 1} the read ${includesAt(before) ? "included" : "did not include"} it, from ${okOffset} it ${includesAt(at) ? "still included" : "did not"}. ` +
          `A list ends once no completion arrives for its idle time: ${whole.ms} ms with stream_idle_timeout_ms=${LIST_IDLE_MS}, ${defaultWait.ms} ms with the node's default; the WebSocket ${ws?.open === true ? "was still open after" : "had closed within"} ${WS_READ_MS / 1000} s and sent ${checkpoints.length} offset checkpoints${checkpoints.length > 0 ? ` up to offset ${Math.max(...checkpoints)}` : ""}. ` +
          `Asking from past the ledger end answered ${past.status}${codeOf(past) === null ? "" : ` ${codeOf(past) ?? ""}`}. ` +
          (sameOffset && exclusive
            ? "So a completion's offset is its transaction's: the call log can tie a completion to its transaction by offset, and a client resumes with beginExclusive set to the last offset it saw, a completion's or a checkpoint's."
            : "So offsets do not line up as the documents describe, and the evidence has the numbers."),
        evidence: {
          begin: setup.begin,
          okOffset,
          completionOffset: setup.ok.completionOffset,
          updateOffset: setup.ok.updateOffset,
          fromBefore: describeRead(before),
          fromAt: describeRead(at),
          listMs: { withIdle: whole.ms, nodeDefault: defaultWait.ms },
          pastEnd: { status: past.status, code: codeOf(past) },
          checkpoints: checkpoints.length,
          maxCheckpoint: checkpoints.length > 0 ? Math.max(...checkpoints) : null,
        },
      };
    },
  );
});

test("retention: how long completions are kept", async () => {
  await answerWith("retention", "How long are completions kept, and for how long is a command id deduplicated?", async () => {
    const setup = await prepared();
    const pruned = await ledgerCall(targetOf(ADMIN_USER), "/v2/state/latest-pruned-offsets");
    const prunedBody = jsonOf(pruned.text) as { participantPrunedUpToInclusive?: unknown } | undefined;
    const prunedUpTo = typeof prunedBody?.participantPrunedUpToInclusive === "number" ? prunedBody.participantPrunedUpToInclusive : 0;
    // The earliest completion still readable, for every party, as Sandtable's reader.
    const earliestAnswer = await ledgerCall(targetOf(READER_USER), `/v2/commands/command-completions?limit=1&stream_idle_timeout_ms=${LIST_IDLE_MS}`, {
      body: completionsRequest(null, 0),
    });
    const earliest = completionsIn(listItems(earliestAnswer.text) ?? [])[0] ?? null;
    const okAnswer = await ledgerCall(targetOf(SUBMITTER), `/v2/commands/command-completions?stream_idle_timeout_ms=${LIST_IDLE_MS}`, {
      body: completionsRequest([party.alice], setup.begin),
    });
    const ok = completionsIn(listItems(okAnswer.text) ?? []).find((item) => item.commandId === ids.ok && succeeded(item)) ?? null;
    const duplicate = setup.sync.find((answer) => answer.label === "duplicate");
    return {
      answer:
        `${pruned.status !== 200 ? `The pruned offsets could not be read (${pruned.status} ${codeOf(pruned) ?? ""}).` : prunedUpTo === 0 ? "bank-a has never been pruned." : `bank-a has been pruned up to offset ${prunedUpTo}.`} ` +
        (earliest === null
          ? `Its earliest completion could not be read as ${READER_USER} (${earliestAnswer.status}${codeOf(earliestAnswer) === null ? "" : ` ${codeOf(earliestAnswer) ?? ""}`}).`
          : `Its earliest completion, at offset ${String(earliest.offset)} recorded at ${String(earliest.recordTime)}, is still readable.`) +
        ` The committed command's completion reports the deduplication period ${JSON.stringify(ok?.deduplication ?? null)}, and resubmitting its id answered ${String(duplicate?.status)}${duplicate?.code === null || duplicate === undefined ? "" : ` ${duplicate.code}`}. ` +
        (prunedUpTo === 0
          ? "So completions are kept as long as the participant keeps its ledger, and Sandtable configures no pruning: the call log can look a command's outcome up at any later time by offset, while a command id is deduplicated only for the period above, after which a client may reuse it."
          : "So completions before the pruned offset are gone: the call log must read outcomes before pruning removes them."),
      evidence: {
        prunedUpTo,
        prunedStatus: pruned.status,
        earliest:
          earliest === null ? { status: earliestAnswer.status, code: codeOf(earliestAnswer) } : { offset: earliest.offset, recordTime: earliest.recordTime },
        okDeduplication: ok?.deduplication ?? null,
        duplicate,
      },
    };
  });
});

// Whether packages/canton-client has a gRPC client for the Ledger API: a .proto or a service name of
// com.daml.ledger.api anywhere in its source.
async function ledgerGrpcFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(ts|proto)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
        const text = await readFile(path, "utf8");
        if (/com\.daml\.ledger\.api|CommandCompletionService/.test(text)) found.push(path.slice(root.length + 1));
      }
    }
  };
  await walk(join(root, "packages", "canton-client", "src"));
  return found;
}

test("grpc: whether the gRPC CommandCompletionService was asked", async () => {
  await answerWith("grpc", "Was the gRPC CommandCompletionService asked too, as packages/canton-client speaks it?", async () => {
    const files = await ledgerGrpcFiles(net.suite.ctx.root);
    return {
      answer:
        files.length === 0
          ? "No: packages/canton-client speaks gRPC only to the Admin API, and the Ledger API only as JSON, so no gRPC client was added for this (AGENTS.md). The JSON Ledger API's completion endpoints are the gRPC service's GetCompletions and CompletionStream with the caller's token (Endpoints.scala; the JSON API docs), so the rights above are the gRPC service's. So Sandtable reads completions as JSON and needs no gRPC Ledger API client for the call log."
          : `packages/canton-client names the gRPC Ledger API in ${files.join(", ")}, but this experiment asked only through JSON; a later run should ask through it too.`,
      evidence: { ledgerGrpcFiles: files },
    };
  });
});
