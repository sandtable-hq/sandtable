import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { accessWith, fixture, hangingFetch, replay } from "../test-support.ts";
import type { FetchFn } from "../transport.ts";

const admin = { userId: "ledger-api-user" };

test("a call's signal cancels its request in flight, and the call rejects with the signal's reason", async () => {
  const ledger = accessWith(hangingFetch, { timeoutMs: 60_000 }).ledger("bank-a", admin);
  const controller = new AbortController();
  const pending = ledger.updateById("u-1", { kind: "any-party" }, { signal: controller.signal });
  const reason = new Error("the privacy view gave up");
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);
});

test("a signal that is already aborted sends nothing", async () => {
  const fake = replay(fixture("ledger/participant-id"));
  const reason = new Error("too late");
  await assert.rejects(
    accessWith(fake.fetch)
      .ledger("bank-a", admin)
      .participantId({ signal: AbortSignal.abort(reason) }),
    (error: unknown) => error === reason,
  );
  assert.equal(fake.seen.length, 0);
});

test("a call's timeout cancels the request and is a NodeError unreachable, code TIMEOUT", async () => {
  const ledger = accessWith(hangingFetch, { timeoutMs: 60_000 }).ledger("bank-a", admin);
  const started = Date.now();
  await assert.rejects(
    ledger.parties({ timeoutMs: 20 }),
    (error: unknown) => error instanceof NodeError && error.reason === "unreachable" && error.code === "TIMEOUT",
  );
  assert.ok(Date.now() - started < 5_000);
});

test("the timeout bounds the whole call, across the pages of a list", async () => {
  // Each page answers after 15 ms; the call may take 25 ms, so the second page runs out of time.
  const pages = [fixture("ledger/parties-page-1"), fixture("ledger/parties-page-2")];
  const slow: FetchFn = async (input, init) => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    init.signal?.throwIfAborted();
    const page = pages.shift();
    if (page === undefined) throw new Error(`unexpected ${input}`);
    return new Response(JSON.stringify(page.response.body), { status: 200, headers: { "content-type": "application/json" } });
  };
  await assert.rejects(
    accessWith(slow, { timeoutMs: 60_000 }).ledger("bank-a", admin).parties({ timeoutMs: 25 }),
    (error: unknown) => error instanceof NodeError && error.code === "TIMEOUT",
  );
});

test("a readiness probe that runs out of time is not ready; one that is cancelled rejects", async () => {
  const ledger = accessWith(hangingFetch, { timeoutMs: 60_000 }).ledger("bank-a", admin);
  assert.equal(await ledger.ready({ timeoutMs: 20 }), false);
  const reason = new Error("cancelled");
  await assert.rejects(ledger.ready({ signal: AbortSignal.abort(reason) }), (error: unknown) => error === reason);
});

test("without options a call behaves as before, and options with neither field change nothing", async () => {
  const fake = replay(fixture("ledger/participant-id"), fixture("ledger/participant-id"));
  const ledger = accessWith(fake.fetch).ledger("bank-a", admin);
  assert.equal(await ledger.participantId(), await ledger.participantId({}));
});
