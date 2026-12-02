// Experiment E15 (PLAN.md section 18, phase A0): the JSON Ledger API behind a proxy, streams included.
// PLAN.md, "How an app's UI connects": an app's UI reaches each unit's JSON Ledger API through the app
// gateway, /sandtable/ledger/<unit>/<user>/..., which adds the user's token (as the Authorization
// header, and for WebSockets also as the jwt.token.<token> subprotocol), and "the proxy must carry
// every call a UI makes, streams included [A0]". This experiment makes those calls through the
// hello app's gateway on qual-a0 and directly to bank-a's JSON Ledger API, and compares.
//
// Questions, one test and one finding each, in order:
//   http-parity       plain HTTP reads give the same status, content type, and body both ways
//   submit            a command submitted through the gateway (issuer-app creates a hello Token, with
//                     the example's own sandtable.js) commits as that user, and the call log has it
//   large-acs         a large active-contracts answer (SANDTABLE_E15_CONTRACTS, default 300, of the
//                     issuer's Tokens): completeness, size, and time, paged and as a list
//   ws-acs            the active-contracts WebSocket delivers the same snapshot, and how it ends
//   ws-updates        the /v2/updates WebSocket opens through the gateway and delivers a transaction
//                     made after it opened; and what a page's subprotocols change
//   ws-completions    the same for both completion WebSockets, /v2/commands/command-completions and
//                     the deprecated /v2/commands/completions
//   ws-idle           every stream left idle for SANDTABLE_E15_IDLE_S (default 150) seconds: does it
//                     stay open, and what the node does at its idle limit, including a WebSocket that
//                     never sends its request
//   ws-client-close   closing each stream from the client side completes the closing handshake
//   node-errors       the node's refusals (a read and a submission the user has no right to, a Daml
//                     assertion, a body that is not JSON, an unknown path) reach the page unchanged
//   ws-errors         a stream the user has no right to, and a request that is not JSON, fail the
//                     same way through the gateway
//   headers           which response headers the gateway changes, and whether request headers the
//                     node reads (Request-Timeout, traceparent) reach it
//   compression       what Accept-Encoding does, both ways
//   chunked-request   a request body sent chunked
//   request-size      a 1 MiB body, and an 11 MiB one past the node's 10 MiB limit
//
// What it starts and changes: nothing beyond qual-a0. It creates Tokens on bank-a: up to
// SANDTABLE_E15_CONTRACTS once per network (later runs top the count up), and a few per run. Every
// refused submission is refused before it commits. About 6 minutes once qual-a0 is up, most of it
// the idle period.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e15-proxy.qual.ts
// or with the others: npm run qualify -- experiments.
//
// Sources: features/apps/server/gateway.ts (how the gateway proxies HTTP and upgrades, and what
// headers it drops and adds); the JSON Ledger API OpenAPI document (version 3.7.5, a patch newer than
// the stack) and AsyncAPI pages on docs.canton.network (/reference/json-api-asyncapi-reference: in the
// stack's Canton the WebSocket channels are /v2/updates, /v2/state/active-contracts,
// /v2/commands/command-completions, and /v2/commands/completions; /v2/updates/flats and
// /v2/updates/trees lost their actions); docs.canton.network /sdks-tools/api-reference/json-api ("Auth
// via WebSockets": daml.ws.auth and jwt.token.<token>; errors as frames); and the Canton source at
// tag v3.7.4 on GitHub (community/ledger/ledger-json-api): Endpoints.scala (the node always answers
// Sec-WebSocket-Protocol: daml.ws.auth and does not require it; the Authorization header wins over
// the subprotocol; list endpoints take ?limit and ?stream_idle_timeout_ms and answer 413 past
// http-list-max-elements-limit), JsonApiConfig.scala (that limit defaults to 200, the list wait to
// 0.5 s, the request timeout to 20 s), HttpService.scala (request bodies are limited to the
// max inbound message size, 10 MiB by default), RequestTimeoutDirective.scala (a Request-Timeout
// header below 1 s or above 60 s answers 400), and IndexServiceConfig.scala (an idle stream checks
// for a new offset checkpoint after 1 minute).
//
// Assumes, where nothing has checked it yet:
//   - the node ends the active-contracts WebSocket once the snapshot is sent; if it does not, the
//     test closes it after 15 s of quiet and says so
//   - a transaction or completion reaches a stream within 30 s of its submission

import { after, before, test } from "node:test";
import { appRoutes } from "@sandtable/feature-apps/shared";
import { connect, SandtableError, type Sandtable } from "../../examples/template/ui/sandtable.js";
import {
  acsPageOf,
  closeAnswer,
  compareIds,
  deliveryAnswer,
  firstItem,
  idleAnswer,
  isCompletionOf,
  isTransaction,
  kib,
  parityAnswer,
  parityReads,
  positiveInt,
  seconds,
  streamReport,
  subprotocolNote,
  type Delivery,
  type ParityResult,
  type StreamReport,
} from "./e15-proxy.ts";
import {
  acsPageRequest,
  acsRequest,
  answerDifferences,
  classifyItem,
  completionStreamRequest,
  completionsIn,
  completionsRequest,
  countKinds,
  createCommand,
  directTarget,
  exerciseCommand,
  gatewayTarget,
  headerDifferences,
  jsCommands,
  jsonOf,
  ledgerCall,
  ledgerErrorOf,
  listItems,
  updatesRequest,
  wsUrl,
  type HttpAnswer,
  type HttpCallOptions,
  type LedgerTarget,
} from "./ledger-wire.ts";
import { A0_TEMPLATES, A0_UNITS, A0_USERS, openA0Network, type A0Network } from "./network.ts";
import { openBrowserWebSocket, openWebSocket, WsRefused, type BrowserSocket, type WsClosed, type WsConnection } from "./ws-client.ts";

const UNIT = A0_UNITS.a;
const TOKEN = A0_TEMPLATES.token;
const ISSUER = A0_USERS.issuer;
const ALICE = A0_USERS.alice;
const run = Date.now().toString(36);
const CONTRACTS = positiveInt(process.env["SANDTABLE_E15_CONTRACTS"], 300);
const IDLE_MS = positiveInt(process.env["SANDTABLE_E15_IDLE_S"], 150) * 1000;
const BATCH = 50;
const DELIVERY_MS = 30_000;
const ACS_DESCRIPTION = "e15 acs";

let net: A0Network;
let sandtable: Sandtable;
const party = { issuer: "", alice: "" };
const direct: Record<string, LedgerTarget> = {};
const gateway: Record<string, LedgerTarget> = {};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// Runs a question and records its finding, answered or not. A question that could not be answered
// fails its test.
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

async function ledgerEndOf(target: LedgerTarget): Promise<number> {
  const answer = await ledgerCall(target, "/v2/state/ledger-end");
  const offset = (jsonOf(answer.text) as { offset?: unknown } | undefined)?.offset;
  if (answer.status !== 200 || typeof offset !== "number")
    throw new Error(`GET /v2/state/ledger-end (${target.via}) answered ${answer.status}: ${answer.text.slice(0, 200)}`);
  return offset;
}

const brief = (answer: HttpAnswer): { status: number; bytes: number; ms: number } => ({ status: answer.status, bytes: answer.bytes, ms: answer.ms });
const codeOf = (answer: HttpAnswer): string | null => ledgerErrorOf(jsonOf(answer.text))?.code ?? null;

before(async () => {
  net = await openA0Network("E15");
  sandtable = await connect({ base: net.gateway });
  party.issuer = sandtable.party("issuer", UNIT);
  party.alice = sandtable.party("alice", UNIT);
  const jsonApi = net.endpoint(UNIT, "json-api").address;
  for (const user of [ISSUER, ALICE]) {
    direct[user] = directTarget(jsonApi, await net.token(user, UNIT));
    gateway[user] = gatewayTarget(net.gateway, UNIT, user);
  }
});

const rawStreams: { name: string; label: string; via: "direct" | "gateway"; ws: WsConnection }[] = [];
// How each raw stream ended, once it has: filled from its `closed` promise.
const closedSnapshots = new Map<WsConnection, WsClosed>();
const browserStreams: { label: string; via: "direct" | "gateway"; socket: BrowserSocket; closed: { code: number; wasClean: boolean; at: number } | null }[] =
  [];

after(async () => {
  for (const stream of rawStreams) stream.ws.destroy();
  // Every page socket, opened or not: one whose handshake failed (a mismatched subprotocol) stays
  // connected until close() is called, and kept the test process alive in the first live run.
  for (const stream of browserStreams) {
    try {
      stream.socket.close();
    } catch {
      // Already closed.
    }
  }
  await net?.close();
});

const directOf = (user: string): LedgerTarget => {
  const target = direct[user];
  if (target === undefined) throw new Error(`no direct target for ${user}`);
  return target;
};
const gatewayOf = (user: string): LedgerTarget => {
  const target = gateway[user];
  if (target === undefined) throw new Error(`no gateway target for ${user}`);
  return target;
};
const both = (user: string): LedgerTarget[] => [directOf(user), gatewayOf(user)];
const sideName = (target: LedgerTarget): string => (target.via === "direct" ? "directly" : "through the gateway");

// ---- Plain HTTP ---------------------------------------------------------------------------------

test("http-parity: plain HTTP reads answer the same through the gateway as directly", async () => {
  await answerWith("http-parity", "Do plain HTTP calls through the gateway give the same answers as direct calls to the node?", async () => {
    const offset = await ledgerEndOf(directOf(ALICE));
    const results: ParityResult[] = [];
    for (const read of parityReads(ALICE, acsPageRequest([party.alice], offset, 50, null))) {
      const options: HttpCallOptions = read.body === undefined ? { method: read.method } : { method: read.method, body: read.body };
      const fromNode = await ledgerCall(directOf(ALICE), read.path, options);
      const fromGateway = await ledgerCall(gatewayOf(ALICE), read.path, options);
      results.push({
        method: read.method,
        path: read.path,
        direct: brief(fromNode),
        gateway: brief(fromGateway),
        differences: answerDifferences(fromNode, fromGateway),
      });
    }
    const ledgerEnd = { before: await ledgerEndOf(directOf(ALICE)), through: await ledgerEndOf(gatewayOf(ALICE)), after: await ledgerEndOf(directOf(ALICE)) };
    return { answer: parityAnswer(results, ledgerEnd), evidence: { user: ALICE, results, ledgerEnd } };
  });
});

let submitted: { contractId: string; updateId: string; offset: number } | null = null;

test("submit: a command submitted through the gateway commits as the user the path names", async () => {
  await answerWith("submit", "Does a command submitted through the gateway commit as the user it names, and does Sandtable's call log record it?", async () => {
    const commandId = `e15-${run}-submit`;
    const started = performance.now();
    const created = await sandtable.as(ISSUER).create(TOKEN, { issuer: party.issuer, owner: party.alice, description: `e15 ${run} submit` }, { commandId });
    const gatewayMs = Math.round(performance.now() - started);
    submitted = { contractId: created.contractId, updateId: created.updateId, offset: created.offset };

    // The same submission directly, for its time.
    const directAnswer = await ledgerCall(directOf(ISSUER), "/v2/commands/submit-and-wait", {
      body: jsCommands({
        commands: [createCommand(TOKEN, { issuer: party.issuer, owner: party.alice, description: `e15 ${run} direct` })],
        commandId: `e15-${run}-direct`,
        actAs: [party.issuer],
        userId: ISSUER,
      }),
    });

    // The node's own record of it, read directly: its completion names the submitting user.
    const completions = await ledgerCall(directOf(ISSUER), "/v2/commands/command-completions?stream_idle_timeout_ms=2000", {
      body: completionsRequest([party.issuer], created.offset - 1),
    });
    const completion = completionsIn(listItems(completions.text) ?? []).find((item) => item.commandId === commandId) ?? null;
    const calls = await net.suite.daemon.client.call(appRoutes.calls, { query: { app: "hello" } });
    const logged = calls.calls.find((call) => call.updateId === created.updateId) ?? null;

    const parts = [
      `issuer-app's create through the gateway committed as update ${created.updateId.slice(0, 16)}… at offset ${created.offset} in ${gatewayMs} ms` +
        ` (the same submission directly answered ${directAnswer.status} in ${directAnswer.ms} ms).`,
      completion === null
        ? `The node's completions for the issuer did not include command ${commandId} (${completions.status}).`
        : `The node's completion for it names user ${String(completion.userId)} and offset ${String(completion.offset)}.`,
      logged === null
        ? "Sandtable's call log has no call with its update id."
        : `Sandtable's call log recorded it: ${logged.method} ${logged.path}, status ${String(logged.status)}, ${(logged.commands ?? []).map((command) => `${command.kind} ${command.templateId}`).join(", ")}, with its update id.`,
    ];
    const asUser = completion?.userId === ISSUER;
    parts.push(
      asUser && logged !== null
        ? "So the gateway carries submissions as the user the path names, and the call log reads their outcome from the answer."
        : "So something in that chain differs from the design: the evidence says which part.",
    );
    return {
      answer: parts.join(" "),
      evidence: {
        commandId,
        updateId: created.updateId,
        offset: created.offset,
        gatewayMs,
        direct: brief(directAnswer),
        completion,
        callLog:
          logged === null
            ? null
            : { status: logged.status, path: logged.path, commands: logged.commands, websocket: logged.websocket, durationMs: logged.durationMs },
      },
    };
  });
});

// ---- A large active-contracts answer ---------------------------------------------------------------

const acs: { offset: number; ids: Set<string>; created: number; total: number } = { offset: 0, ids: new Set(), created: 0, total: 0 };

async function readPages(
  target: LedgerTarget,
  parties: string[],
  offset: number,
): Promise<{ ids: string[]; pages: number; wireBytes: number; bytes: number; ms: number; problem: string | null }> {
  const ids: string[] = [];
  let token: string | null = null;
  let pages = 0;
  let wireBytes = 0;
  let bytes = 0;
  let ms = 0;
  while (pages < 1000) {
    const answer = await ledgerCall(target, "/v2/state/active-contracts-page", { body: acsPageRequest(parties, offset, 200, token) });
    pages += 1;
    wireBytes += answer.wireBytes;
    bytes += answer.bytes;
    ms += answer.ms;
    const page = acsPageOf(answer.text);
    if (answer.status !== 200 || "problem" in page)
      return { ids, pages, wireBytes, bytes, ms, problem: `${answer.status}: ${"problem" in page ? page.problem : answer.text.slice(0, 200)}` };
    ids.push(...page.ids);
    if (page.next === null) return { ids, pages, wireBytes, bytes, ms, problem: null };
    token = page.next;
  }
  return { ids, pages, wireBytes, bytes, ms, problem: "more than 1000 pages" };
}

test("large-acs: a large active-contracts answer arrives complete through the gateway", async () => {
  await answerWith(
    "large-acs",
    `Does an active-contracts answer of a few hundred contracts arrive complete through the gateway, and at what size and time?`,
    async () => {
      const issuer = sandtable.as(ISSUER);
      const existing = (await issuer.activeContracts({ templateIds: [TOKEN] })).filter((contract) =>
        String(contract.payload["description"] ?? "").startsWith(ACS_DESCRIPTION),
      ).length;
      const missing = Math.max(0, CONTRACTS - existing);
      for (let made = 0; made < missing; made += BATCH) {
        const count = Math.min(BATCH, missing - made);
        await issuer.submit(
          Array.from({ length: count }, (_, index) => ({
            CreateCommand: {
              templateId: TOKEN,
              createArguments: { issuer: party.issuer, owner: party.alice, description: `${ACS_DESCRIPTION} ${run} ${made + index}` },
            },
          })),
        );
      }
      acs.created = missing;
      acs.offset = await ledgerEndOf(directOf(ISSUER));

      const paged = {
        direct: await readPages(directOf(ISSUER), [party.issuer], acs.offset),
        gateway: await readPages(gatewayOf(ISSUER), [party.issuer], acs.offset),
      };
      for (const id of paged.direct.ids) acs.ids.add(id);
      acs.total = paged.direct.ids.length;
      const same = compareIds(paged.direct.ids, paged.gateway.ids);

      // The list endpoint, whole and with a limit.
      const list = [];
      for (const query of ["", "?limit=100"]) {
        for (const target of both(ISSUER)) {
          const answer = await ledgerCall(target, `/v2/state/active-contracts${query}`, { body: acsRequest([party.issuer], acs.offset) });
          list.push({ query, via: target.via, ...brief(answer), code: codeOf(answer), items: listItems(answer.text)?.length ?? null });
        }
      }
      const listWhole = list.filter((item) => item.query === "");
      const listSame = listWhole.length === 2 && listWhole[0]?.status === listWhole[1]?.status && listWhole[0]?.code === listWhole[1]?.code;
      const limited = list.filter((item) => item.query !== "");

      const parts = [
        `The issuer's ${acs.total} active contracts (${existing + missing} of them E15's Tokens, ${missing} created in this run)` +
          ` came back ${same.same ? "complete" : `different (${same.onlyLeft} only directly, ${same.onlyRight} only through the gateway)`} through the paged endpoint:` +
          ` ${paged.gateway.pages} pages of up to 200, ${kib(paged.gateway.bytes)} in ${paged.gateway.ms} ms through the gateway, ${kib(paged.direct.bytes)} in ${paged.direct.ms} ms directly.`,
        `The list endpoint POST /v2/state/active-contracts answered ${listWhole.map((item) => `${item.status}${item.code === null ? "" : ` ${item.code}`} ${item.via === "direct" ? "directly" : "through the gateway"}`).join(" and ")}` +
          `${listWhole.some((item) => item.status === 413) ? ", the node's limit of 200 elements for a list" : ""};` +
          ` with ?limit=100 it answered ${limited.map((item) => `${item.status} with ${String(item.items)} items ${item.via === "direct" ? "directly" : "through the gateway"}`).join(" and ")}.`,
      ];
      if (paged.direct.problem !== null || paged.gateway.problem !== null)
        parts.push(`Paging stopped: ${paged.direct.problem ?? ""} ${paged.gateway.problem ?? ""}.`);
      parts.push(
        same.same && listSame && paged.gateway.problem === null
          ? "So the gateway carries a large answer whole. A UI reads a large set with the paged endpoint or the WebSocket, as sandtable.js does, never the list endpoint, which the node refuses past 200 elements whoever proxies it."
          : "So the gateway changes large answers in the way above, and features/apps/server/gateway.ts needs a look before a UI relies on it.",
      );
      return {
        answer: parts.join(" "),
        evidence: {
          offset: acs.offset,
          contracts: acs.total,
          e15Tokens: existing + missing,
          createdThisRun: missing,
          paged: {
            direct: {
              pages: paged.direct.pages,
              contracts: paged.direct.ids.length,
              bytes: paged.direct.bytes,
              wireBytes: paged.direct.wireBytes,
              ms: paged.direct.ms,
              problem: paged.direct.problem,
            },
            gateway: {
              pages: paged.gateway.pages,
              contracts: paged.gateway.ids.length,
              bytes: paged.gateway.bytes,
              wireBytes: paged.gateway.wireBytes,
              ms: paged.gateway.ms,
              problem: paged.gateway.problem,
            },
            same,
          },
          list,
        },
      };
    },
  );
});

// Waits until the connection ends, or until no message has arrived for `quietMs`.
async function settle(ws: WsConnection, quietMs: number, maxMs: number): Promise<"closed" | "quiet" | "timeout"> {
  const deadline = Date.now() + maxMs;
  let ended = false;
  void ws.closed.then(() => (ended = true));
  for (;;) {
    if (ended) return "closed";
    const last = ws.messages.at(-1)?.at ?? ws.openedAt;
    if (Date.now() - last > quietMs) return "quiet";
    if (Date.now() > deadline) return "timeout";
    await sleep(200);
  }
}

interface AcsStreamResult {
  via: "direct" | "gateway";
  protocol: string | null;
  ended: "closed" | "quiet" | "timeout";
  ms: number;
  messages: number;
  bytes: number;
  kinds: Record<string, number>;
  same: { same: boolean; onlyLeft: number; onlyRight: number };
  closed: { by: WsClosed["by"]; code: number | null; reason: string; clean: boolean };
}

test("ws-acs: the active-contracts WebSocket delivers the same snapshot through the gateway", async () => {
  await answerWith("ws-acs", "Does the active-contracts WebSocket deliver the whole snapshot through the gateway, and how does it end?", async () => {
    if (acs.offset === 0) throw new Error("large-acs did not run, so there is no snapshot to compare");
    const results: AcsStreamResult[] = [];
    for (const target of both(ISSUER)) {
      const ws = await openWebSocket({ url: `${target.base}/v2/state/active-contracts`, protocols: target.wsProtocols });
      const started = performance.now();
      ws.send(JSON.stringify(acsRequest([party.issuer], acs.offset)));
      const ended = await settle(ws, 15_000, 120_000);
      const ms = Math.round(performance.now() - started);
      let closed: WsClosed;
      if (ended === "closed") closed = await ws.closed;
      else closed = await ws.close(1000, "done");
      const items = ws.messages.map((message) => classifyItem(message.text));
      const ids = items.flatMap((item) => (item.kind === "contract" && item.contractId !== null ? [item.contractId] : []));
      results.push({
        via: target.via,
        protocol: ws.protocol,
        ended,
        ms: ended === "closed" ? Math.round(closed.at - ws.openedAt) : ms,
        messages: ws.messages.length,
        bytes: ws.messages.reduce((sum, message) => sum + message.bytes, 0),
        kinds: countKinds(items),
        same: compareIds(acs.ids, ids),
        closed: { by: closed.by, code: closed.code, reason: closed.reason, clean: closed.clean },
      });
    }
    const describe = (result: AcsStreamResult): string =>
      `${result.via === "direct" ? "directly" : "through the gateway"} it delivered ${result.kinds["contract"] ?? 0} contracts` +
      ` (${result.same.same ? "the same ids as the paged read" : `${result.same.onlyLeft} missing, ${result.same.onlyRight} extra`}), ${kib(result.bytes)} in ${result.ms} ms,` +
      (result.ended === "closed"
        ? ` and then the ${result.closed.by === "network" ? "connection ended without a close frame" : `${result.closed.by} closed it with code ${String(result.closed.code)}`}`
        : ` and then stayed open with nothing more to send until the client closed it`);
    const gatewayResult = results.find((result) => result.via === "gateway");
    const directResult = results.find((result) => result.via === "direct");
    const whole = gatewayResult?.same.same === true;
    const endsAlike = gatewayResult?.ended === directResult?.ended && gatewayResult?.closed.code === directResult?.closed.code;
    return {
      answer:
        `${results.map(describe).join("; ")}. ` +
        (whole && endsAlike
          ? `So the gateway carries the ACS stream whole, and it ends as it does directly${gatewayResult?.ended === "closed" ? ": a UI can take the close as the end of the snapshot" : ": a UI must stop reading by itself, since the node keeps the socket open"}.`
          : "So the ACS stream differs through the gateway as above, and features/apps/server/gateway.ts needs a look."),
      evidence: { offset: acs.offset, contracts: acs.total, results },
    };
  });
});

// ---- Streams -----------------------------------------------------------------------------------

interface StreamCase {
  name: string;
  path: string;
  user: string;
  // The first message, from the offset to begin after. Null for a WebSocket that never asks.
  request: ((begin: number) => unknown) | null;
}

interface StreamSetup {
  commandId: string;
  updateId: string;
  submittedAt: number;
  refused: { label: string; status: number; body: string }[];
}

let streamSetup: Promise<StreamSetup> | null = null;

// Opens every stream directly and through the gateway, then submits one command they should all see:
// issuer-app creates a Token for alice through the gateway.
function openStreams(): Promise<StreamSetup> {
  streamSetup ??= (async (): Promise<StreamSetup> => {
    const cases: StreamCase[] = [
      { name: "updates", path: "/v2/updates", user: ALICE, request: (begin) => updatesRequest([party.alice], begin) },
      { name: "command-completions", path: "/v2/commands/command-completions", user: ISSUER, request: (begin) => completionsRequest([party.issuer], begin) },
      { name: "completions", path: "/v2/commands/completions", user: ISSUER, request: (begin) => completionStreamRequest([party.issuer], begin, null) },
      { name: "silent", path: "/v2/updates", user: ALICE, request: null },
    ];
    const refused: StreamSetup["refused"] = [];
    for (const item of cases) {
      for (const target of both(item.user)) {
        const label = `${item.name} ${sideName(target)}`;
        try {
          const begin = await ledgerEndOf(directOf(item.user));
          const ws = await openWebSocket({ url: `${target.base}${item.path}`, protocols: target.wsProtocols });
          if (item.request !== null) ws.send(JSON.stringify(item.request(begin)));
          void ws.closed.then((closed) => closedSnapshots.set(ws, closed));
          rawStreams.push({ name: item.name, label, via: target.via, ws });
        } catch (error) {
          refused.push({
            label,
            status: error instanceof WsRefused ? error.status : 0,
            body: error instanceof WsRefused ? error.body.slice(0, 500) : messageOf(error),
          });
        }
      }
    }
    // What a page's own WebSocket does, with the subprotocols it may offer.
    const token = directOf(ALICE).wsProtocols.filter((protocol) => protocol.startsWith("jwt.token."));
    const pages: [string, "direct" | "gateway", string, string[]][] = [
      ["a page offering no subprotocol, through the gateway", "gateway", wsUrl(gatewayOf(ALICE), "/v2/updates"), []],
      ["a page offering daml.ws.auth, through the gateway", "gateway", wsUrl(gatewayOf(ALICE), "/v2/updates"), ["daml.ws.auth"]],
      ["a page offering daml.ws.auth and its token, directly", "direct", wsUrl(directOf(ALICE), "/v2/updates"), ["daml.ws.auth", ...token]],
      ["a page offering only its token, directly", "direct", wsUrl(directOf(ALICE), "/v2/updates"), token],
    ];
    for (const [label, via, url, protocols] of pages) {
      const socket = await openBrowserWebSocket(url, protocols);
      const entry: (typeof browserStreams)[number] = { label, via, socket, closed: null };
      void socket.closed.then((event) => (entry.closed = event));
      if (socket.opened) socket.send(JSON.stringify(updatesRequest([party.alice], await ledgerEndOf(directOf(ALICE)))));
      browserStreams.push(entry);
    }
    await sleep(2000);
    const commandId = `e15-${run}-stream`;
    const submittedAt = Date.now();
    const created = await sandtable.as(ISSUER).create(TOKEN, { issuer: party.issuer, owner: party.alice, description: `e15 ${run} stream` }, { commandId });
    return { commandId, updateId: created.updateId, submittedAt, refused };
  })();
  return streamSetup;
}

async function deliveries(names: string[], match: (text: string) => boolean, setup: StreamSetup, withPages: boolean): Promise<Delivery[]> {
  const found: Delivery[] = [];
  for (const stream of rawStreams.filter((item) => names.includes(item.name))) {
    const message = await stream.ws.next((item) => match(item.text), Math.max(0, setup.submittedAt + DELIVERY_MS - Date.now()));
    found.push({
      label: stream.label,
      via: stream.via,
      opened: true,
      error: null,
      protocol: stream.ws.protocol,
      afterMs: message === null ? null : message.at - setup.submittedAt,
    });
  }
  for (const refused of setup.refused.filter((item) => names.some((name) => item.label.startsWith(`${name} `)))) {
    found.push({
      label: refused.label,
      via: refused.label.includes("gateway") ? "gateway" : "direct",
      opened: false,
      error: `${refused.status} ${refused.body}`,
      protocol: null,
      afterMs: null,
    });
  }
  if (withPages) {
    for (const page of browserStreams) {
      const deadline = setup.submittedAt + DELIVERY_MS;
      while (page.socket.opened && !page.socket.messages.some((message) => match(message.text)) && Date.now() < deadline) await sleep(200);
      const message = page.socket.messages.find((item) => match(item.text));
      found.push({
        label: page.label,
        via: page.via,
        opened: page.socket.opened,
        error: page.socket.error,
        protocol: page.socket.protocol === "" ? null : page.socket.protocol,
        afterMs: message === undefined ? null : message.at - setup.submittedAt,
      });
    }
  }
  return found;
}

test("ws-updates: the updates WebSocket opens through the gateway and delivers what happens after", async () => {
  await answerWith(
    "ws-updates",
    "Does the /v2/updates WebSocket open through the gateway and deliver a transaction made after it opened, and which subprotocols must a page offer?",
    async () => {
      const setup = await openStreams();
      const got = await deliveries(["updates"], (text) => isTransaction(setup.updateId)(classifyItem(text)), setup, true);
      const page = (label: string): Delivery | undefined => got.find((item) => item.label.startsWith(label));
      return {
        answer: `${deliveryAnswer("updates", "alice-app's /v2/updates stream, then issuer-app gave alice a Token", got, DELIVERY_MS)} ${subprotocolNote({
          gatewayNone: page("a page offering no subprotocol"),
          gatewayAuth: page("a page offering daml.ws.auth, through"),
          directTokenOnly: page("a page offering only its token"),
        })}`,
        evidence: { updateId: setup.updateId, deliveries: got },
      };
    },
  );
});

test("ws-completions: both completion WebSockets deliver a completion made after they opened", async () => {
  await answerWith(
    "ws-completions",
    "Do /v2/commands/command-completions and the deprecated /v2/commands/completions WebSockets open through the gateway and deliver a completion made after they opened?",
    async () => {
      const setup = await openStreams();
      const got = await deliveries(["command-completions", "completions"], (text) => isCompletionOf(setup.commandId)(classifyItem(text)), setup, false);
      const viaGateway = rawStreams.find((stream) => stream.name === "command-completions" && stream.via === "gateway");
      const completion = viaGateway === undefined ? null : firstItem(viaGateway.ws.messages, isCompletionOf(setup.commandId));
      return {
        answer: deliveryAnswer("completions", "issuer-app's two completion streams, then issuer-app submitted a create", got, DELIVERY_MS),
        evidence: { commandId: setup.commandId, deliveries: got, completion: completion?.item ?? null },
      };
    },
  );
});

test("ws-idle: idle streams stay open, and what the node does at its idle limit", async () => {
  await answerWith(
    "ws-idle",
    `Do the streams stay open through the gateway while idle for ${seconds(IDLE_MS)}, and what does the node do at its idle limit, if it has one?`,
    async () => {
      const setup = await openStreams();
      const wait = setup.submittedAt + IDLE_MS - Date.now();
      if (wait > 0) await sleep(wait);
      const reports: StreamReport[] = rawStreams.map((stream) =>
        streamReport({
          label: stream.label,
          openedAt: stream.ws.openedAt,
          messages: stream.ws.messages,
          pings: stream.ws.pings,
          closed: closedSnapshots.get(stream.ws) ?? null,
        }),
      );
      const pages = browserStreams
        .filter((page) => page.socket.opened)
        .map((page) => ({
          label: page.label,
          open: page.closed === null,
          closeCode: page.closed?.code ?? null,
          wasClean: page.closed?.wasClean ?? null,
          messages: page.socket.messages.length,
        }));
      const pagesOpen = pages.filter((page) => page.open).length;
      return {
        answer: `${idleAnswer(reports, IDLE_MS)} Of ${pages.length} page WebSockets (Node's own WebSocket, as a browser's), ${pagesOpen} stayed open.`,
        evidence: { idleSeconds: IDLE_MS / 1000, streams: reports, pages },
      };
    },
  );
});

test("ws-client-close: closing a stream from the page completes the closing handshake through the gateway", async () => {
  await answerWith("ws-client-close", "Does closing a stream from the client side end it cleanly through the gateway?", async () => {
    await openStreams();
    const results: { label: string; closed: WsClosed | null; ms: number | null }[] = [];
    for (const stream of rawStreams) {
      if (!stream.ws.isOpen) {
        results.push({ label: stream.label, closed: null, ms: null });
        continue;
      }
      const started = performance.now();
      const closed = await stream.ws.close(1000, "done", 10_000);
      results.push({ label: stream.label, closed, ms: Math.round(performance.now() - started) });
    }
    const pages = [];
    for (const page of browserStreams.filter((item) => item.socket.opened && item.closed === null)) {
      page.socket.close(1000, "done");
      const event = await Promise.race([page.socket.closed, sleep(10_000).then(() => null)]);
      pages.push({ label: page.label, code: event?.code ?? null, wasClean: event?.wasClean ?? null });
    }
    const pagesClean = pages.filter((page) => page.wasClean === true).length;
    return {
      answer: `${closeAnswer(results)} Of ${pages.length} page WebSockets closed with code 1000, ${pagesClean} reported a clean close.`,
      evidence: { streams: results.map((result) => ({ label: result.label, ms: result.ms, closed: result.closed })), pages },
    };
  });
});

// ---- Errors -------------------------------------------------------------------------------------

interface ErrorCase {
  name: string;
  method: "GET" | "POST";
  path: string;
  // The body for one side. A command id differs per side, so the second is no duplicate.
  body: ((side: string) => unknown) | null;
  contentType?: string;
}

interface ErrorSide {
  status: number;
  bytes: number;
  ms: number;
  code: string | null;
  contentType: string | null;
}

interface ErrorResult {
  name: string;
  direct: ErrorSide;
  gateway: ErrorSide;
  differences: string[];
}

test("node-errors: the node's refusals reach the page unchanged in status and body", async () => {
  await answerWith("node-errors", "Does an error from the node reach the page through the gateway unchanged in status and body?", async () => {
    const offset = await ledgerEndOf(directOf(ALICE));
    const token = submitted?.contractId ?? null;
    const cases: ErrorCase[] = [
      {
        name: "a read as a party the user has no right to",
        method: "POST",
        path: "/v2/state/active-contracts-page",
        body: () => acsPageRequest([party.issuer], offset, 10, null),
      },
      {
        name: "a submission as a party the user has no right to",
        method: "POST",
        path: "/v2/commands/submit-and-wait",
        body: (side) =>
          jsCommands({
            commands: [createCommand(TOKEN, { issuer: party.issuer, owner: party.alice, description: "no right" })],
            commandId: `e15-${run}-noright-${side}`,
            actAs: [party.issuer],
            userId: ALICE,
          }),
      },
      { name: "a body that is not JSON", method: "POST", path: "/v2/commands/submit-and-wait", body: () => "{", contentType: "application/json" },
      { name: "a path the node does not have", method: "GET", path: "/v2/no-such-path", body: null },
    ];
    if (token !== null)
      cases.push({
        name: "a choice whose Daml assertion fails (alice offers her Token to herself)",
        method: "POST",
        path: "/v2/commands/submit-and-wait",
        body: (side) =>
          jsCommands({
            commands: [exerciseCommand(TOKEN, token, "Offer", { newOwner: party.alice })],
            commandId: `e15-${run}-assert-${side}`,
            actAs: [party.alice],
            userId: ALICE,
          }),
      });
    const results: ErrorResult[] = [];
    for (const item of cases) {
      const call = (target: LedgerTarget): Promise<HttpAnswer> => {
        const options: HttpCallOptions = { method: item.method };
        if (item.body !== null) options.body = item.body(target.via);
        if (item.contentType !== undefined) options.headers = { "content-type": item.contentType };
        return ledgerCall(target, item.path, options);
      };
      const fromNode = await call(directOf(ALICE));
      const fromGateway = await call(gatewayOf(ALICE));
      // The command id is the one part of the body that differs per side by design.
      const neutral = (answer: HttpAnswer): HttpAnswer => ({
        ...answer,
        text: answer.text.replace(new RegExp(`e15-${run}-(noright|assert)-(direct|gateway)`, "g"), "<command id>"),
      });
      results.push({
        name: item.name,
        direct: { ...brief(fromNode), code: codeOf(fromNode), contentType: fromNode.headers["content-type"] ?? null },
        gateway: { ...brief(fromGateway), code: codeOf(fromGateway), contentType: fromGateway.headers["content-type"] ?? null },
        differences: answerDifferences(neutral(fromNode), neutral(fromGateway)),
      });
    }
    // What the example's sandtable.js makes of the first: the node's status and code.
    let client: { status: number; code: string | null } | null = null;
    try {
      await sandtable.as(ALICE).post("/v2/state/active-contracts-page", acsPageRequest([party.issuer], offset, 10, null));
    } catch (error) {
      if (error instanceof SandtableError) client = { status: error.status, code: error.code };
    }
    const same = results.filter((result) => result.differences.length === 0);
    const describe = (result: ErrorResult): string =>
      `${result.name}: ${result.direct.status}${result.direct.code === null ? "" : ` ${result.direct.code}`}${result.differences.length === 0 ? "" : ` directly but ${result.differences.join(", ")}`}`;
    const first = results[0];
    const clientSame = client !== null && first !== undefined && client.status === first.direct.status && client.code === first.direct.code;
    return {
      answer:
        `${same.length} of ${results.length} refusals reached the page unchanged in status, content type, and body (trace ids aside): ${results.map(describe).join("; ")}. ` +
        `sandtable.js reported the first as ${client === null ? "no SandtableError" : `status ${client.status}, code ${String(client.code)}`}${clientSame ? ", the node's own" : ""}. ` +
        (same.length === results.length
          ? "So a UI sees the node's errors as the node sends them, and sandtable.js's hints apply through the gateway."
          : "So the gateway changes some errors, and the cases above need a fix in features/apps/server/gateway.ts."),
      evidence: { results, sandtableJs: client },
    };
  });
});

test("ws-errors: a refused stream fails the same way through the gateway", async () => {
  await answerWith(
    "ws-errors",
    "When the node refuses a stream (no right to the party, or a request that is not JSON), does the page see the same through the gateway?",
    async () => {
      const offset = await ledgerEndOf(directOf(ALICE));
      const cases: [string, string][] = [
        ["updates for a party the user has no right to", JSON.stringify(updatesRequest([party.issuer], offset))],
        ["a first message that is not JSON", "not json"],
      ];
      const results: {
        name: string;
        via: "direct" | "gateway";
        handshake: number;
        first: Record<string, unknown> | null;
        closedBy: string | null;
        closeCode: number | null;
      }[] = [];
      for (const [name, first] of cases) {
        for (const target of both(ALICE)) {
          try {
            const ws = await openWebSocket({ url: `${target.base}/v2/updates`, protocols: target.wsProtocols });
            ws.send(first);
            const message = await ws.next(() => true, 10_000);
            const ended = await Promise.race([ws.closed, sleep(5000).then(() => null)]);
            const closed = ended ?? (await ws.close(1000, "done"));
            const item = message === null ? null : classifyItem(message.text);
            results.push({
              name,
              via: target.via,
              handshake: ws.status,
              first:
                item === null ? null : item.kind === "error" ? { kind: "error", code: item.error.code, grpc: item.error.grpcCodeValue } : { kind: item.kind },
              closedBy: ended === null ? "client, after 5 s" : closed.by,
              closeCode: closed.code,
            });
          } catch (error) {
            results.push({
              name,
              via: target.via,
              handshake: error instanceof WsRefused ? error.status : 0,
              first:
                error instanceof WsRefused
                  ? { kind: "refused", code: ledgerErrorOf(jsonOf(error.body))?.code ?? null }
                  : { kind: "failed", error: messageOf(error) },
              closedBy: null,
              closeCode: null,
            });
          }
        }
      }
      const pairs = cases.map(([name]) => {
        const sides = results.filter((result) => result.name === name);
        const [one, two] = sides;
        const same = one !== undefined && two !== undefined && JSON.stringify({ ...one, via: "" }) === JSON.stringify({ ...two, via: "" });
        const shown = one?.first === null || one?.first === undefined ? "no message" : JSON.stringify(one.first);
        return {
          name,
          same,
          text: `${name}: handshake ${String(one?.handshake)}, then ${shown}, closed by ${String(one?.closedBy)} with code ${String(one?.closeCode)}`,
        };
      });
      const allSame = pairs.every((pair) => pair.same);
      return {
        answer:
          `${pairs.map((pair) => `${pair.text}${pair.same ? ", the same through the gateway" : ", but differently through the gateway"}`).join("; ")}. ` +
          (allSame
            ? "So a stream's errors reach the page as the node sends them: a UI reads an error as a message on an open socket, not as a refused handshake."
            : "So the gateway changes how a refused stream looks, and the evidence shows each side."),
        evidence: { results },
      };
    },
  );
});

// ---- What else the gateway does -------------------------------------------------------------------

test("headers: which response headers the gateway changes, and which request headers reach the node", async () => {
  await answerWith(
    "headers",
    "Which response headers does the gateway change, and do the request headers the node reads (Request-Timeout, traceparent) reach it?",
    async () => {
      const version = { direct: await ledgerCall(directOf(ALICE), "/v2/version"), gateway: await ledgerCall(gatewayOf(ALICE), "/v2/version") };
      const differences = headerDifferences(version.direct.headers, version.gateway.headers);
      // A Request-Timeout below the node's 1 s lower bound answers 400 (RequestTimeoutDirective.scala).
      const timeouts = [];
      for (const target of both(ALICE)) {
        const answer = await ledgerCall(target, "/v2/version", { headers: { "request-timeout": "100" } });
        timeouts.push({ via: target.via, status: answer.status });
      }
      // A traceparent's trace id comes back as the error's traceId when the node read the header.
      const traceId = Buffer.from(run.padEnd(16, "0")).toString("hex").slice(0, 32);
      const offset = await ledgerEndOf(directOf(ALICE));
      const traces = [];
      for (const target of both(ALICE)) {
        const answer = await ledgerCall(target, "/v2/state/active-contracts-page", {
          body: acsPageRequest([party.issuer], offset, 10, null),
          headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
        });
        const body = jsonOf(answer.text) as { traceId?: unknown } | undefined;
        traces.push({ via: target.via, status: answer.status, traceIdKept: body?.traceId === traceId });
      }
      const timeoutSame = timeouts[0]?.status === timeouts[1]?.status;
      const traceSame = traces[0]?.traceIdKept === traces[1]?.traceIdKept;
      const list = (names: string[]): string => (names.length === 0 ? "none" : names.join(", "));
      return {
        answer:
          `For GET /v2/version the gateway's answer lacked ${list(differences.onlyDirect)}, added ${list(differences.onlyGateway)}, and changed ${list(differences.changed)}` +
          ` (date, connection, and length headers aside). A Request-Timeout of 100 ms answered ${timeouts.map((item) => `${item.status} ${item.via === "direct" ? "directly" : "through the gateway"}`).join(" and ")}.` +
          ` A traceparent's trace id came back as the error's traceId ${traces.map((item) => `${item.traceIdKept ? "" : "not "}${item.via === "direct" ? "directly" : "through the gateway"}`).join(" and ")}. ` +
          (timeoutSame && traceSame && differences.onlyGateway.length === 0
            ? "So the headers a UI or the node rely on cross the gateway; the only change is what the gateway drops by design (set-cookie and hop-by-hop headers)."
            : "So the gateway changes headers as listed, and features/apps/server/gateway.ts or its docs need to say so."),
        evidence: {
          version: { direct: Object.keys(version.direct.headers).sort(), gateway: Object.keys(version.gateway.headers).sort(), differences },
          requestTimeout: timeouts,
          traceparent: traces,
        },
      };
    },
  );
});

test("compression: what Accept-Encoding does, both ways", async () => {
  await answerWith("compression", "Does the node compress its answers, and does the gateway pass compressed answers through intact?", async () => {
    const offset = acs.offset > 0 ? acs.offset : await ledgerEndOf(directOf(ISSUER));
    const reads: [string, HttpCallOptions][] = [
      ["/v2/packages", { method: "GET" }],
      ["/v2/state/active-contracts-page", { body: acsPageRequest([party.issuer], offset, 200, null) }],
    ];
    const results = [];
    for (const [path, options] of reads) {
      const sides = [];
      for (const target of both(ISSUER)) {
        const answer = await ledgerCall(target, path, { ...options, headers: { "accept-encoding": "gzip, deflate, br" } });
        sides.push({
          via: target.via,
          status: answer.status,
          encoding: answer.headers["content-encoding"] ?? null,
          wireBytes: answer.wireBytes,
          bytes: answer.bytes,
          error: answer.error,
          text: answer.text,
        });
      }
      const [one, two] = sides;
      results.push({
        path,
        sides: sides.map(({ text: _text, ...rest }) => rest),
        sameBody: one !== undefined && two !== undefined && one.text === two.text,
      });
    }
    const encodings = new Set(results.flatMap((result) => result.sides.map((side) => side.encoding ?? "none")));
    const compressed = [...encodings].some((encoding) => encoding !== "none");
    const intact = results.every((result) => result.sameBody && result.sides.every((side) => side.error === null));
    return {
      answer:
        `Asked for gzip, deflate, or br, the node answered with content encoding ${[...encodings].join(" and ")}, and the gateway's answers ${intact ? "decoded to the same bodies" : "did not decode to the same bodies"}` +
        ` (${results.map((result) => `${result.path}: ${result.sides.map((side) => `${kib(side.wireBytes)} on the wire ${side.via === "direct" ? "directly" : "through the gateway"}`).join(", ")}`).join("; ")}). ` +
        (compressed
          ? intact
            ? "So compression crosses the gateway untouched, and the call log must decode it, as calls.ts does."
            : "So a compressed answer is damaged through the gateway: features/apps/server/gateway.ts must pass Content-Encoding and the bytes as they are."
          : "So the node does not compress, and nothing in the gateway depends on it; large answers cost their full size on loopback."),
      evidence: { results },
    };
  });
});

test("chunked-request: a request body sent chunked reaches the node", async () => {
  await answerWith("chunked-request", "Does a request body sent with Transfer-Encoding: chunked reach the node the same through the gateway?", async () => {
    const offset = await ledgerEndOf(directOf(ALICE));
    const body = acsPageRequest([party.alice], offset, 50, null);
    const plain = await ledgerCall(directOf(ALICE), "/v2/state/active-contracts-page", { body });
    const chunkedDirect = await ledgerCall(directOf(ALICE), "/v2/state/active-contracts-page", { body, chunked: true });
    const chunkedGateway = await ledgerCall(gatewayOf(ALICE), "/v2/state/active-contracts-page", { body, chunked: true });
    const directSame = answerDifferences(plain, chunkedDirect);
    const gatewaySame = answerDifferences(plain, chunkedGateway);
    return {
      answer:
        `With a Content-Length the node answered ${plain.status}; sent chunked it answered ${chunkedDirect.status} directly${directSame.length === 0 ? " with the same body" : ` (${directSame.join(", ")})`}` +
        ` and ${chunkedGateway.status} through the gateway${gatewaySame.length === 0 ? " with the same body" : ` (${gatewaySame.join(", ")})`}. ` +
        (gatewaySame.length === 0
          ? "So a chunked body crosses the gateway, which sends it on chunked itself because it drops Transfer-Encoding as a hop-by-hop header."
          : "So a chunked request body does not cross the gateway as sent, and features/apps/server/gateway.ts needs a fix."),
      evidence: { plain: brief(plain), chunkedDirect: brief(chunkedDirect), chunkedGateway: brief(chunkedGateway), directSame, gatewaySame },
    };
  });
});

test("request-size: a 1 MiB body, and one past the node's 10 MiB limit", async () => {
  await answerWith("request-size", "How do a 1 MiB request body and an 11 MiB one fare, directly and through the gateway?", async () => {
    const results: {
      mib: number;
      via: "direct" | "gateway";
      status: number;
      bytes: number;
      ms: number;
      code: string | null;
      text: string | null;
      error: string | null;
      sendError: string | null;
    }[] = [];
    for (const mib of [1, 11]) {
      for (const target of both(ALICE)) {
        // alice-app creates a Token whose signatory is the issuer, which it may not act as: the node
        // refuses it after reading the body, so nothing is committed.
        const body = jsCommands({
          commands: [createCommand(TOKEN, { issuer: party.issuer, owner: party.alice, description: "x".repeat(mib * 1024 * 1024) })],
          commandId: `e15-${run}-size-${mib}-${target.via}`,
          actAs: [party.alice],
          userId: ALICE,
        });
        const answer = await ledgerCall(target, "/v2/commands/submit-and-wait", { body, timeoutMs: 120_000 });
        results.push({
          mib,
          via: target.via,
          ...brief(answer),
          code: codeOf(answer),
          text: codeOf(answer) === null ? answer.text.slice(0, 200) : null,
          error: answer.error,
          sendError: answer.sendError,
        });
      }
    }
    const describe = (mib: number): string =>
      results
        .filter((result) => result.mib === mib)
        .map(
          (result) =>
            `${result.status === 0 ? `no answer (${String(result.error)})` : `${result.status}${result.code === null ? "" : ` ${result.code}`}`}${result.sendError === null ? "" : ` (sending failed: ${result.sendError})`} ${result.via === "direct" ? "directly" : "through the gateway"}`,
        )
        .join(", ");
    const pairSame = (mib: number): boolean => {
      const [one, two] = results.filter((result) => result.mib === mib);
      return one !== undefined && two !== undefined && one.status === two.status && one.code === two.code;
    };
    return {
      answer:
        `A 1 MiB body was answered ${describe(1)}; an 11 MiB body ${describe(11)}. ` +
        (pairSame(1) && pairSame(11)
          ? "So the gateway sets no size limit of its own and passes the node's: a UI's request is limited only by the node's 10 MiB."
          : "So the gateway answers large bodies differently from the node, as listed, and features/apps/server/gateway.ts needs to pass the node's refusal through."),
      evidence: { results },
    };
  });
});
