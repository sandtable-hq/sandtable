import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { hangingFetch, refusingFetch, replay } from "./test-support.ts";
import { send, urlOf } from "./transport.ts";

const base = "http://127.0.0.1:21175";

test("urlOf appends the path to the base, keeping a path in the base, and repeats query names", () => {
  assert.equal(urlOf(base, "/v2/parties").toString(), "http://127.0.0.1:21175/v2/parties");
  assert.equal(urlOf("http://127.0.0.1:21103/api/validator/", "/readyz").toString(), "http://127.0.0.1:21103/api/validator/readyz");
  const url = urlOf(base, "/v2/state/ledger-end", [
    ["synchronizer_id", "global-domain::1220ab"],
    ["synchronizer_id", "private-1::1220cd"],
  ]);
  assert.deepEqual(url.searchParams.getAll("synchronizer_id"), ["global-domain::1220ab", "private-1::1220cd"]);
});

test("send sends a JSON body with its content type and returns the answer as text", async () => {
  const fake = replay({ request: { method: "POST", path: "/v2/users" }, response: { status: 200, body: { user: { id: "x" } } } });
  const response = await send(
    { fetch: fake.fetch, timeoutMs: 1000 },
    { method: "POST", base, path: "/v2/users", body: { json: { user: { id: "x" } } }, headers: { Authorization: "Bearer t" } },
  );
  assert.equal(response.status, 200);
  assert.equal(response.what, "POST /v2/users");
  assert.deepEqual(JSON.parse(response.text), { user: { id: "x" } });
  const seen = fake.seen[0];
  assert.equal(seen?.headers.get("content-type"), "application/json");
  assert.equal(seen?.headers.get("authorization"), "Bearer t");
  assert.deepEqual(seen?.body, { user: { id: "x" } });
});

test("send sends bytes with the given content type", async () => {
  const fake = replay({ request: { method: "POST", path: "/v2/dars" }, response: { status: 200, body: {} } });
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4]);
  await send({ fetch: fake.fetch, timeoutMs: 1000 }, { method: "POST", base, path: "/v2/dars", body: { bytes, contentType: "application/octet-stream" } });
  assert.equal(fake.seen[0]?.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(fake.seen[0]?.body, bytes);
});

test("a refused connection is unreachable, with the system error code", async () => {
  await assert.rejects(send({ fetch: refusingFetch, timeoutMs: 1000 }, { method: "GET", base, path: "/v2/parties" }), (error: unknown) => {
    assert.ok(error instanceof NodeError);
    assert.equal(error.reason, "unreachable");
    assert.equal(error.code, "ECONNREFUSED");
    assert.match(error.message, /GET \/v2\/parties on 127\.0\.0\.1:21175/);
    return true;
  });
});

test("no answer within the timeout is unreachable, with code TIMEOUT", async () => {
  await assert.rejects(send({ fetch: hangingFetch, timeoutMs: 20 }, { method: "GET", base, path: "/readyz" }), (error: unknown) => {
    assert.ok(error instanceof NodeError);
    assert.equal(error.reason, "unreachable");
    assert.equal(error.code, "TIMEOUT");
    return true;
  });
});

test("a per-request timeout overrides the default", async () => {
  const started = Date.now();
  await assert.rejects(send({ fetch: hangingFetch, timeoutMs: 60_000 }, { method: "GET", base, path: "/readyz", timeoutMs: 20 }), { code: "TIMEOUT" });
  assert.ok(Date.now() - started < 5000);
});

test("cancelling rejects with the signal's reason, not a NodeError", async () => {
  const controller = new AbortController();
  const pending = send({ fetch: hangingFetch, timeoutMs: 60_000, signal: controller.signal }, { method: "GET", base, path: "/readyz" });
  const reason = new Error("operation cancelled");
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);
});

test("a signal that is already aborted stops the request before it is sent", async () => {
  const fake = replay();
  const reason = new Error("cancelled earlier");
  await assert.rejects(
    send({ fetch: fake.fetch, timeoutMs: 1000, signal: AbortSignal.abort(reason) }, { method: "GET", base, path: "/readyz" }),
    (error: unknown) => error === reason,
  );
  assert.equal(fake.seen.length, 0);
});
