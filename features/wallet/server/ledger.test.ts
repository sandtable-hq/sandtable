// The wallet's calls to the JSON Ledger API, against a stub node that answers as the recorded
// fixtures in packages/canton-client do.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { RPC_CODES, RpcError } from "./errors.ts";
import { LedgerError, READ_POSTS, fetchLedger, ledgerRequest } from "./ledger.ts";

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const seen: Seen[] = [];
let node: Server;
let base: string;
let answer: { status: number; type: string; body: string } = { status: 200, type: "application/json", body: "{}" };

function fixtureBody(name: string): unknown {
  return (
    JSON.parse(readFileSync(new URL(`../../../packages/canton-client/src/testdata/ledger/${name}.json`, import.meta.url), "utf8")) as {
      response: { body: unknown };
    }
  ).response.body;
}

before(async () => {
  node = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body });
      response.writeHead(answer.status, { "Content-Type": answer.type });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => node.close(() => resolve())));

const signal = new AbortController().signal;

test("submit-and-wait posts JsCommands with the token in the Authorization header only, and reads the update id and completion offset", async () => {
  answer = { status: 200, type: "application/json", body: JSON.stringify({ updateId: "1220abc", completionOffset: 345 }) };
  const outcome = await fetchLedger.submitAndWait(base, "secret-token", { commands: [], commandId: "c", actAs: ["a::1"], userId: "alice-app" }, signal);
  assert.deepEqual(outcome, { updateId: "1220abc", completionOffset: 345 });
  const last = seen.at(-1);
  assert.equal(last?.method, "POST");
  assert.equal(last?.url, "/v2/commands/submit-and-wait");
  assert.equal(last?.headers.authorization, "Bearer secret-token");
  assert.ok(!last?.url.includes("secret-token"));
  assert.deepEqual(JSON.parse(last?.body ?? "null"), { commands: [], commandId: "c", actAs: ["a::1"], userId: "alice-app" });
});

test("the node's JsCantonError is a refusal with its code and cause", async () => {
  answer = { status: 400, type: "application/json", body: JSON.stringify(fixtureBody("submit-interpretation-error")) };
  await assert.rejects(
    fetchLedger.submitAndWait(base, "t", { commands: [] }, signal),
    (error: unknown) =>
      error instanceof LedgerError &&
      error.kind === "refused" &&
      error.status === 400 &&
      error.nodeCode === "DAML_INTERPRETATION_ERROR" &&
      error.message === "DAML_INTERPRETATION_ERROR: Interpretation error: Error: User abort: not allowed",
  );
  answer = { status: 400, type: "text/plain", body: "Invalid value for: body" };
  await assert.rejects(
    fetchLedger.call(base, "t", { method: "post", path: "/v2/updates", query: new URLSearchParams(), body: {} }, signal),
    (error: unknown) => error instanceof LedgerError && error.message === "HTTP 400: Invalid value for: body" && error.nodeCode === null,
  );
  answer = { status: 200, type: "application/json", body: JSON.stringify({ transaction: {} }) };
  await assert.rejects(fetchLedger.submitAndWait(base, "t", {}, signal), /no updateId and completionOffset/);
});

test("a node that does not answer is unreachable", async () => {
  await assert.rejects(
    fetchLedger.call("http://127.0.0.1:9", "t", { method: "get", path: "/v2/version", query: new URLSearchParams(), body: undefined }, signal),
    (error: unknown) => error instanceof LedgerError && error.kind === "unreachable",
  );
});

test("a read passes its query, and a GET sends no body", async () => {
  answer = { status: 200, type: "application/json", body: JSON.stringify({ offset: 9 }) };
  const result = await fetchLedger.call(
    base,
    "t",
    { method: "get", path: "/v2/state/ledger-end", query: new URLSearchParams({ a: "1" }), body: undefined },
    signal,
  );
  assert.deepEqual(result, { offset: 9 });
  assert.equal(seen.at(-1)?.url, "/v2/state/ledger-end?a=1");
  assert.equal(seen.at(-1)?.body, "");
});

test("ledgerApi's requests: reads only, path templates filled, and paths kept to the Ledger API", () => {
  assert.deepEqual(ledgerRequest({ requestMethod: "get", resource: "/v2/users/{user-id}/rights", path: { "user-id": "a b" } }), {
    method: "get",
    path: "/v2/users/a%20b/rights",
    query: new URLSearchParams(),
    body: undefined,
  });
  for (const path of READ_POSTS) assert.equal(ledgerRequest({ requestMethod: "post", resource: path, body: { x: 1 } }).path, path);
  const refuse = (params: Parameters<typeof ledgerRequest>[0]): number => {
    try {
      ledgerRequest(params);
    } catch (error) {
      assert.ok(error instanceof RpcError);
      return error.code;
    }
    assert.fail("expected a refusal");
  };
  assert.equal(refuse({ requestMethod: "post", resource: "/v2/commands/submit-and-wait-for-transaction" }), RPC_CODES.unauthorized);
  assert.equal(refuse({ requestMethod: "post", resource: "/v2/interactive-submission/executeAndWait" }), RPC_CODES.unauthorized);
  assert.equal(refuse({ requestMethod: "put", resource: "/v2/version" }), RPC_CODES.unauthorized);
  assert.equal(refuse({ requestMethod: "get", resource: "/v2/parties/{party}" }), RPC_CODES.invalidParams);
  // A path parameter is one segment, whatever it holds.
  assert.equal(ledgerRequest({ requestMethod: "get", resource: "/v2/parties/{party}", path: { party: "../../x" } }).path, "/v2/parties/..%2F..%2Fx");
  assert.equal(refuse({ requestMethod: "get", resource: "https://elsewhere.example/v2/version" }), RPC_CODES.invalidParams);
});
