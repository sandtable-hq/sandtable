import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { errorOf, readFailure, reasonOf } from "./errors.ts";
import { accessWith, fixture, replay } from "./test-support.ts";
import type { HttpResponse } from "./transport.ts";

const actor = { userId: "ledger-api-user" };

function responseOf(name: string): HttpResponse {
  const { request, response } = fixture(name);
  const text = typeof response.body === "string" ? response.body : JSON.stringify(response.body);
  return { status: response.status, contentType: response.contentType ?? null, text, what: `${request.method} ${request.path}` };
}

// Every recorded error answer, the reason it maps to, and the upstream code it keeps.
const CASES: [fixture: string, reason: NodeError["reason"], code: string | null][] = [
  ["ledger/unauthenticated", "unauthorized", "NA"],
  ["ledger/permission-denied", "unauthorized", "NA"],
  ["ledger/update-by-id-not-found", "not-found", "UPDATE_NOT_FOUND"],
  ["ledger/user-not-found", "not-found", "USER_NOT_FOUND"],
  ["ledger/convert-record-time-not-found", "not-found", "RECORD_TIME_NOT_FOUND"],
  ["ledger/create-user-exists", "conflict", "USER_ALREADY_EXISTS"],
  ["ledger/submit-duplicate", "conflict", "DUPLICATE_COMMAND"],
  ["ledger/convert-record-time-not-observed", "rejected", "RECORD_TIME_NOT_OBSERVED_YET"],
  ["ledger/submit-interpretation-error", "rejected", "DAML_INTERPRETATION_ERROR"],
  ["ledger/unavailable", "unreachable", "SERVICE_NOT_RUNNING"],
  ["ledger/html-error", "unreachable", null],
  ["ledger/undecodable-body", "protocol", null],
  ["ledger/internal-error", "protocol", "INTERNAL"],
  ["splice/not-found", "not-found", null],
  ["splice/bad-request", "rejected", null],
];

for (const [name, reason, code] of CASES) {
  test(`${name} maps to ${reason}`, () => {
    const failure = readFailure(responseOf(name));
    assert.equal(reasonOf(failure), reason);
    const error = errorOf(failure);
    assert.ok(error instanceof NodeError);
    assert.equal(error.reason, reason);
    assert.equal(error.code, code);
    assert.match(error.message, new RegExp(`answered ${failure.status}`));
  });
}

test("a JsCantonError keeps its context, gRPC code, and cause", () => {
  const failure = readFailure(responseOf("ledger/submit-duplicate"));
  assert.equal(failure.grpcCode, 6);
  assert.equal(failure.context.completion_offset, "345");
  assert.match(failure.cause, /already been successfully processed/);
  assert.equal(failure.parsed, true);
});

test("the gRPC code decides when the HTTP status says less", () => {
  const response = (status: number, grpcCodeValue: number, code: string): HttpResponse => ({
    status,
    contentType: "application/json",
    text: JSON.stringify({ code, cause: "x", context: {}, errorCategory: 1, grpcCodeValue }),
    what: "POST /v2/x",
  });
  assert.equal(reasonOf(readFailure(response(400, 16, "NA"))), "unauthorized");
  assert.equal(reasonOf(readFailure(response(400, 5, "SOMETHING"))), "not-found");
  assert.equal(reasonOf(readFailure(response(400, 6, "SOMETHING"))), "conflict");
  assert.equal(reasonOf(readFailure(response(500, 14, "SOMETHING"))), "unreachable");
  assert.equal(reasonOf(readFailure(response(400, 9, "PACKAGE_NOT_FOUND"))), "not-found");
  assert.equal(reasonOf(readFailure(response(400, 9, "PARTY_ALREADY_EXISTS"))), "conflict");
});

test("an error answer whose body is not JSON keeps the start of the body as its cause", () => {
  const failure = readFailure(responseOf("ledger/undecodable-body"));
  assert.equal(failure.parsed, false);
  assert.match(failure.cause, /Missing required field/);
});

// The same mapping, end to end through NodeAccess.
for (const [name, reason] of [
  ["ledger/unauthenticated", "unauthorized"],
  ["ledger/permission-denied", "unauthorized"],
  ["ledger/unavailable", "unreachable"],
  ["ledger/internal-error", "protocol"],
  ["ledger/html-error", "unreachable"],
] as const) {
  test(`parties() rejects with ${reason} on ${name}`, async () => {
    const ledger = accessWith(replay(fixture(name)).fetch).ledger("bank-a", actor);
    await assert.rejects(ledger.parties(), (error: unknown) => error instanceof NodeError && error.reason === reason);
  });
}

test("a success answer that is not JSON is a protocol error", async () => {
  const fake = replay({
    request: { method: "GET", path: "/v2/parties/participant-id" },
    response: { status: 200, contentType: "text/html", body: "<html></html>" },
  });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", actor).participantId(), (error: unknown) => {
    assert.ok(error instanceof NodeError);
    assert.equal(error.reason, "protocol");
    assert.match(error.message, /GET \/v2\/parties\/participant-id: expected JSON/);
    return true;
  });
});

test("a success answer with a field of the wrong type is a protocol error naming the field", async () => {
  const fake = replay({ request: { method: "GET", path: "/v2/parties/participant-id" }, response: { status: 200, body: { participantId: 7 } } });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", actor).participantId(), /expected "participantId" to be a string/);
});
