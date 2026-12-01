import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { freePort } from "../harness/faults.ts";
import {
  acsPageRequest,
  answerDifferences,
  classifyItem,
  comparableBody,
  completionStreamRequest,
  completionsIn,
  completionsRequest,
  countKinds,
  directTarget,
  gatewayTarget,
  headerDifferences,
  httpCall,
  jsCommands,
  ledgerCall,
  listItems,
  submitForTransaction,
  updatesRequest,
  wsUrl,
  type HttpAnswer,
} from "./ledger-wire.ts";

let server: Server;
let base = "";
const seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.url === "/early") {
      // Begins its answer before reading the body, and ends it once the body is in. (A server that
      // closes instead races the client's sending, which is what E15 records live.)
      response.writeHead(413, { "content-type": "text/plain" });
      response.write("too large");
      request.on("end", () => response.end());
      request.resume();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      if (request.url === "/gzip") {
        response.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
        response.end(gzipSync(JSON.stringify({ zipped: true })));
        return;
      }
      if (request.url === "/error") {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: "PERMISSION_DENIED", cause: "no", context: { tid: "abc" }, traceId: "abc", errorCategory: 8, grpcCodeValue: 7 }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const answer = (fields: Partial<HttpAnswer>): HttpAnswer => ({
  status: 200,
  headers: { "content-type": "application/json" },
  wireBytes: 0,
  bytes: 0,
  text: "",
  ms: 0,
  error: null,
  sendError: null,
  ...fields,
});

test("targets: a direct call carries the token, a gateway call carries none and names the unit and user", () => {
  const direct = directTarget("http://127.0.0.1:36975/", "tok");
  assert.equal(direct.base, "http://127.0.0.1:36975");
  assert.deepEqual(direct.headers, { authorization: "Bearer tok" });
  assert.deepEqual(direct.wsProtocols, ["daml.ws.auth", "jwt.token.tok"]);
  const gateway = gatewayTarget("http://127.0.0.1:36100/", "bank-a", "alice-app");
  assert.equal(gateway.base, "http://127.0.0.1:36100/sandtable/ledger/bank-a/alice-app");
  assert.deepEqual(gateway.headers, {});
  assert.deepEqual(gateway.wsProtocols, ["daml.ws.auth"]);
  assert.equal(wsUrl(gateway, "/v2/updates"), "ws://127.0.0.1:36100/sandtable/ledger/bank-a/alice-app/v2/updates");
});

test("httpCall sends JSON with a length, or chunked, and merges a target's headers", async () => {
  const sent = await ledgerCall(directTarget(base, "tok"), "/json", { body: { a: 1 } });
  assert.equal(sent.status, 200);
  assert.equal(sent.error, null);
  const first = seen.find((item) => item.url === "/json");
  assert.equal(first?.method, "POST");
  assert.equal(first?.headers.authorization, "Bearer tok");
  assert.equal(first?.headers["content-type"], "application/json");
  assert.equal(first?.headers["content-length"], "7");
  assert.equal(first?.body, '{"a":1}');

  await httpCall(`${base}/chunked`, { body: "x".repeat(1000), chunked: true });
  const chunked = seen.find((item) => item.url === "/chunked");
  assert.equal(chunked?.headers["transfer-encoding"], "chunked");
  assert.equal(chunked?.headers["content-length"], undefined);
  assert.equal(chunked?.body.length, 1000);
});

test("httpCall decodes a compressed answer and keeps both sizes", async () => {
  const zipped = await httpCall(`${base}/gzip`, { headers: { "accept-encoding": "gzip" } });
  assert.equal(zipped.text, '{"zipped":true}');
  assert.equal(zipped.bytes, 15);
  assert.notEqual(zipped.wireBytes, zipped.bytes);
});

test("httpCall never throws: a refused connection is status 0 with the system code", async () => {
  const port = await freePort();
  const refused = await httpCall(`http://127.0.0.1:${port}/`);
  assert.equal(refused.status, 0);
  assert.equal(refused.error, "ECONNREFUSED");
});

test("httpCall keeps an answer that arrives before the body is sent", async () => {
  const early = await httpCall(`${base}/early`, { body: Buffer.alloc(8 * 1024 * 1024, 120) });
  assert.equal(early.status, 413);
  assert.equal(early.text, "too large");
  assert.equal(early.error, null);
});

test("comparableBody drops an error's trace ids and sorts keys, so two refusals compare equal", () => {
  const one = JSON.stringify({ code: "X", cause: "c", context: { tid: "1", participant: "p" }, traceId: "1", correlationId: "a", errorCategory: 8 });
  const two = JSON.stringify({ errorCategory: 8, traceId: "2", cause: "c", code: "X", correlationId: "b", context: { participant: "p", tid: "2" } });
  assert.equal(comparableBody(one), comparableBody(two));
  assert.notEqual(comparableBody(one), comparableBody(two.replace('"c"', '"d"')));
  assert.equal(comparableBody(" plain text \n"), "plain text");
  // Outside an error, ids are kept: two answers naming other ids differ.
  assert.notEqual(comparableBody('{"traceId":"1"}'), comparableBody('{"traceId":"2"}'));
});

test("answerDifferences names the status, the content type, the body, and a failed connection", () => {
  assert.deepEqual(answerDifferences(answer({ text: "{}" }), answer({ text: "{}" })), []);
  const differences = answerDifferences(
    answer({ status: 403, text: "{}" }),
    answer({ status: 502, headers: { "content-type": "text/plain" }, text: "x", error: "ECONNRESET" }),
  );
  assert.equal(differences.length, 4);
  assert.match(differences[0] ?? "", /status 403 directly, 502 through the gateway/);
  assert.equal(
    answerDifferences(
      answer({ headers: { "content-type": "application/json; charset=UTF-8" } }),
      answer({ headers: { "content-type": "application/json;charset=utf-8" } }),
    ).length,
    0,
  );
});

test("headerDifferences ignores per-connection headers and names what one side lacks", () => {
  const diff = headerDifferences(
    { date: "a", "content-type": "application/json", "set-cookie": ["x=1"], "content-length": "5", server: "pekko" },
    { date: "b", "content-type": "text/plain", "transfer-encoding": "chunked", "x-extra": "1", server: "pekko" },
  );
  assert.deepEqual(diff, { onlyDirect: ["set-cookie"], onlyGateway: ["x-extra"], changed: ["content-type"] });
});

test("requests have the shapes the OpenAPI document gives", () => {
  assert.deepEqual(acsPageRequest(["p"], 7, 200, null), {
    activeAtOffset: 7,
    eventFormat: {
      filtersByParty: { p: { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] } },
      verbose: false,
    },
    maxPageSize: 200,
  });
  assert.equal(acsPageRequest(["p"], 7, 200, "t")["pageToken"], "t");
  assert.deepEqual(Object.keys(updatesRequest(["p"], 3)), ["beginExclusive", "updateFormat"]);
  assert.deepEqual(completionsRequest(null, 5), { beginExclusive: 5 });
  assert.deepEqual(completionsRequest(["p"], 5), { parties: ["p"], beginExclusive: 5 });
  assert.deepEqual(completionStreamRequest(["p"], 5, null), { parties: ["p"], beginExclusive: 5 });
  assert.deepEqual(completionStreamRequest(["p"], 5, "u"), { userId: "u", parties: ["p"], beginExclusive: 5 });
  assert.deepEqual(jsCommands({ commands: [], commandId: "c", actAs: ["p"], userId: "u" }), {
    commands: [],
    commandId: "c",
    actAs: ["p"],
    readAs: [],
    userId: "u",
  });
  const withTransaction = submitForTransaction({ commands: [], commandId: "c", actAs: ["p"], userId: "u" });
  assert.deepEqual(Object.keys(withTransaction), ["commands", "transactionFormat"]);
});

test("classifyItem reads every stream's items and errors", () => {
  const transaction = classifyItem(JSON.stringify({ update: { Transaction: { value: { updateId: "u1", offset: 12, events: [] } } } }));
  assert.deepEqual(transaction, { kind: "transaction", updateId: "u1", offset: 12, bytes: transaction.bytes });
  assert.equal(classifyItem(JSON.stringify({ update: { OffsetCheckpoint: { value: { offset: 13, synchronizerTimes: [] } } } })).kind, "checkpoint");
  assert.equal(classifyItem(JSON.stringify({ update: { TopologyTransaction: { value: {} } } })).kind, "topology");
  const contract = classifyItem(JSON.stringify({ contractEntry: { JsActiveContract: { createdEvent: { contractId: "c1" }, synchronizerId: "s" } } }));
  assert.equal(contract.kind === "contract" ? contract.contractId : null, "c1");
  assert.equal(classifyItem(JSON.stringify({ contractEntry: { JsIncompleteAssigned: { value: {} } } })).kind, "incomplete");
  const completion = classifyItem(
    JSON.stringify({
      completionResponse: {
        Completion: {
          value: {
            commandId: "cmd",
            userId: "alice-app",
            actAs: ["alice::1220"],
            offset: 40,
            status: { code: 10, message: "LOCKED", details: [{}] },
            synchronizerTime: {},
            deduplicationPeriod: { DeduplicationDuration: { value: { seconds: 30 } } },
          },
        },
      },
    }),
  );
  assert.equal(completion.kind, "completion");
  if (completion.kind === "completion") {
    assert.deepEqual(completion.completion.status, { code: 10, message: "LOCKED", details: 1 });
    assert.equal(completion.completion.offset, 40);
    assert.deepEqual(completion.completion.actAs, ["alice::1220"]);
    assert.equal(completion.completion.updateId, null);
  }
  const ok = classifyItem(JSON.stringify({ completionResponse: { Completion: { value: { commandId: "c", updateId: "u", offset: "41" } } } }));
  assert.equal(ok.kind === "completion" ? ok.completion.status : "x", null);
  assert.equal(ok.kind === "completion" ? ok.completion.offset : null, 41);
  assert.equal(classifyItem(JSON.stringify({ completionResponse: { OffsetCheckpoint: { value: { offset: 50 } } } })).kind, "checkpoint");
  const error = classifyItem(JSON.stringify({ code: "PERMISSION_DENIED", cause: "c", grpcCodeValue: 7, errorCategory: 8, context: {} }));
  assert.deepEqual(error.kind === "error" ? error.error : null, { code: "PERMISSION_DENIED", cause: "c", grpcCodeValue: 7, errorCategory: 8 });
  assert.equal(classifyItem("not json").kind, "not-json");
  assert.equal(classifyItem("[1]").kind, "other");
});

test("listItems reads a list endpoint's array, and the counts and completions come from it", () => {
  const items = listItems(
    JSON.stringify([
      { completionResponse: { Completion: { value: { commandId: "a", offset: 1 } } } },
      { completionResponse: { OffsetCheckpoint: { value: { offset: 2 } } } },
    ]),
  );
  assert.ok(items);
  assert.deepEqual(countKinds(items), { completion: 1, checkpoint: 1 });
  assert.deepEqual(
    completionsIn(items).map((item) => item.commandId),
    ["a"],
  );
  assert.equal(listItems('{"code":"X","cause":"y"}'), null);
});
