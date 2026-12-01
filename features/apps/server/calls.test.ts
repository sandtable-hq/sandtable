import assert from "node:assert/strict";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { APPS_TOPICS } from "../shared/routes.ts";
import { CALL_LOG_LIMIT } from "../shared/types.ts";
import { CallLog, commandsOf, decodeBody, errorOf, isSubmission, jsonOf, outcomeOf, textError, type CallRecord } from "./calls.ts";

// The JSON Ledger API answers packages/canton-client replays in its own tests.
function fixture(name: string): { response: { status: number; body: unknown } } {
  return JSON.parse(readFileSync(new URL(`../../../packages/canton-client/src/testdata/ledger/${name}.json`, import.meta.url), "utf8")) as {
    response: { status: number; body: unknown };
  };
}

test("submissions are the command submissions of the JSON Ledger API, by method and path", () => {
  assert.ok(isSubmission("POST", "/v2/commands/submit-and-wait-for-transaction"));
  assert.ok(isSubmission("POST", "/v2/commands/submit-and-wait"));
  assert.ok(isSubmission("POST", "/v2/commands/async/submit"));
  assert.ok(!isSubmission("GET", "/v2/commands/submit-and-wait"));
  assert.ok(!isSubmission("POST", "/v2/state/active-contracts"));
});

test("a submission's commands: template, choice, and the size of the arguments, never the arguments", () => {
  const commands = [
    { CreateCommand: { templateId: "#hello:Hello:Token", createArguments: { owner: "alice::1220", description: "a secret" } } },
    { ExerciseCommand: { templateId: "#hello:Hello:Token", contractId: "00ab", choice: "Offer", choiceArgument: { newOwner: "bob::1220" } } },
    { CreateAndExerciseCommand: { templateId: "#hello:Hello:Token", createArguments: {}, choice: "Burn", choiceArgument: {} } },
    { ExerciseByKeyCommand: { templateId: "#hello:Hello:Key", contractKey: "k", choice: "Use", choiceArgument: {} } },
  ];
  const expected = [
    { kind: "create", templateId: "#hello:Hello:Token", choice: null, argumentsBytes: JSON.stringify(commands[0]?.CreateCommand?.createArguments).length },
    { kind: "exercise", templateId: "#hello:Hello:Token", choice: "Offer", argumentsBytes: JSON.stringify({ newOwner: "bob::1220" }).length },
    { kind: "create-and-exercise", templateId: "#hello:Hello:Token", choice: "Burn", argumentsBytes: 4 },
    { kind: "exercise-by-key", templateId: "#hello:Hello:Key", choice: "Use", argumentsBytes: 5 },
  ];
  // JsCommands, as submit-and-wait takes it, and inside `commands`, as submit-and-wait-for-transaction does.
  assert.deepEqual(commandsOf({ commands, commandId: "c1", actAs: ["alice::1220"] }), expected);
  assert.deepEqual(commandsOf({ commands: { commands, commandId: "c1" }, transactionFormat: {} }), expected);
  assert.equal(JSON.stringify(commandsOf({ commands })).includes("a secret"), false);
  assert.equal(commandsOf({ something: "else" }), null);
  assert.equal(commandsOf(null), null);
});

test("a successful submission's update id and offset, from either answer", () => {
  assert.deepEqual(outcomeOf(fixture("submit").response.body), {
    updateId: "122060222cc32e6f305a9f37ebbc2b435962b325ed513a97fff4b65a184a15e202ff",
    offset: 345,
  });
  assert.deepEqual(outcomeOf({ updateId: "1220ab", completionOffset: 12 }), { updateId: "1220ab", offset: 12 });
  assert.deepEqual(outcomeOf({ submissionId: "x" }), { updateId: null, offset: null });
});

test("a failure's code and message: the node's own, the gateway's, or plain text", () => {
  const notFound = fixture("submit-contract-not-found").response.body as { cause: string };
  assert.deepEqual(errorOf(notFound), { source: "node", code: "CONTRACT_NOT_FOUND", message: notFound.cause });
  assert.deepEqual(errorOf({ error: { code: "forbidden", message: "app hello may not act as user carol-app" } }), {
    source: "gateway",
    code: "forbidden",
    message: "app hello may not act as user carol-app",
  });
  assert.equal(errorOf({ unexpected: true }), null);
  assert.deepEqual(textError(400, Buffer.from("Invalid value for: body"), true), { source: "node", code: "HTTP 400", message: "Invalid value for: body" });
  assert.equal(textError(502, Buffer.from("<html>bad gateway</html>"), true), null);
});

test("bodies are read as the node sent them: plain, gzip, brotli, or cut at the limit", () => {
  const body = Buffer.from(JSON.stringify({ code: "X", cause: "y" }));
  assert.deepEqual(jsonOf(decodeBody(body, undefined), true), { code: "X", cause: "y" });
  assert.deepEqual(jsonOf(decodeBody(gzipSync(body), "gzip"), true), { code: "X", cause: "y" });
  assert.deepEqual(jsonOf(decodeBody(brotliCompressSync(body), "br"), true), { code: "X", cause: "y" });
  assert.equal(decodeBody(body, "zstd-unknown"), null);
  assert.equal(decodeBody(Buffer.from("not gzip"), "gzip"), null);
  assert.equal(jsonOf(body, false), null, "a body cut at the limit is not read");
});

function record(fields: Partial<CallRecord> = {}): CallRecord {
  return {
    at: "2026-12-01T10:00:00.000Z",
    user: "alice-app",
    unit: "bank-a",
    method: "GET",
    path: "/v2/state/ledger-end",
    websocket: false,
    status: 200,
    durationMs: 3,
    commands: null,
    updateId: null,
    offset: null,
    error: null,
    ...fields,
  };
}

test("the log keeps the last 500 calls per app, lists them newest first, and publishes each", () => {
  const published: { topic: string; data: unknown }[] = [];
  const log = new CallLog({ publish: (topic, data) => published.push({ topic, data }) });
  for (let index = 0; index < CALL_LOG_LIMIT + 5; index++) log.record("hello", record({ path: `/v2/call/${index}` }));
  log.record("other", record({ user: "bob-app" }));
  const hello = log.list("hello");
  assert.equal(hello.length, CALL_LOG_LIMIT);
  assert.equal(hello[0]?.path, `/v2/call/${CALL_LOG_LIMIT + 4}`);
  assert.equal(hello.at(-1)?.path, "/v2/call/5");
  assert.ok(hello.every((call, index) => index === 0 || (hello[index - 1]?.seq ?? 0) > call.seq));
  assert.equal(log.list("other").length, 1);
  assert.equal(log.list().length, CALL_LOG_LIMIT + 1);
  assert.equal(log.list()[0]?.app, "other");
  assert.deepEqual(log.list("nobody"), []);
  assert.equal(published.length, CALL_LOG_LIMIT + 6);
  assert.deepEqual(published.at(-1), { topic: APPS_TOPICS.calls, data: log.list()[0] });
});
