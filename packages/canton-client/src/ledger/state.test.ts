import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { accessWith, bodyOf, claimsOf, fixture, hangingFetch, refusingFetch, replay } from "../test-support.ts";

const actor = { userId: "ledger-api-user" };
const sync = bodyOf<{ connectedSynchronizers: { synchronizerId: string }[] }>("ledger/connected-synchronizers").connectedSynchronizers[0]?.synchronizerId ?? "";

test("ready() is true on 200 from /readyz, sent to the unit's json-api endpoint as the actor", async () => {
  const fake = replay(fixture("ledger/readyz"));
  assert.equal(await accessWith(fake.fetch).ledger("bank-a", actor).ready(), true);
  assert.equal(fake.seen[0]?.url.toString(), "http://127.0.0.1:21175/readyz");
  assert.equal(claimsOf(fake.seen[0]?.headers.get("authorization") ?? null).sub, "ledger-api-user");
});

test("ready() is false on 503, on a refused connection, and on a timeout", async () => {
  assert.equal(
    await accessWith(replay(fixture("ledger/readyz-unavailable")).fetch)
      .ledger("bank-a", actor)
      .ready(),
    false,
  );
  assert.equal(await accessWith(refusingFetch).ledger("bank-a", actor).ready(), false);
  assert.equal(await accessWith(hangingFetch, { timeoutMs: 20 }).ledger("bank-a", actor).ready(), false);
});

test("ready() is false for a unit that publishes no json-api endpoint", async () => {
  assert.equal(await accessWith(refusingFetch).ledger("nowhere", actor).ready(), false);
});

test("ready() throws when the token is refused, which is a misconfiguration and not a node that is down", async () => {
  const fake = replay({ request: { method: "GET", path: "/readyz" }, response: fixture("ledger/unauthenticated").response });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", actor).ready(), { reason: "unauthorized" });
});

test("participantId() reads /v2/parties/participant-id", async () => {
  const fake = replay(fixture("ledger/participant-id"));
  assert.equal(await accessWith(fake.fetch).ledger("bank-a", actor).participantId(), bodyOf("ledger/participant-id").participantId);
});

test("connectedSynchronizers() returns alias and id", async () => {
  const fake = replay(fixture("ledger/connected-synchronizers"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).connectedSynchronizers(), [{ alias: "global", synchronizerId: sync }]);
});

test("ledgerEnd() names each synchronizer as a synchronizer_id parameter and returns the final record time per synchronizer", async () => {
  const fake = replay(fixture("ledger/ledger-end"));
  const end = await accessWith(fake.fetch).ledger("bank-a", actor).ledgerEnd([sync]);
  const body = bodyOf<{ offset: number; synchronizerTimes: { recordTime: string }[] }>("ledger/ledger-end");
  assert.deepEqual(end, { offset: body.offset, recordTimes: { [sync]: body.synchronizerTimes[0]?.recordTime } });
  assert.deepEqual(fake.seen[0]?.url.searchParams.getAll("synchronizer_id"), [sync]);
});

test("ledgerEnd() with no synchronizers returns the offset and no record times", async () => {
  const fake = replay(fixture("ledger/ledger-end-without-synchronizers"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).ledgerEnd([]), { offset: 331, recordTimes: {} });
  assert.equal(fake.seen[0]?.url.search, "");
});

test("latestPrunedOffset() reads the participant's pruned offset, as a string or a number", async () => {
  assert.equal(
    await accessWith(replay(fixture("ledger/latest-pruned-offsets")).fetch)
      .ledger("bank-a", actor)
      .latestPrunedOffset(),
    0,
  );
  assert.equal(
    await accessWith(replay(fixture("ledger/latest-pruned-offsets-pruned")).fetch)
      .ledger("bank-a", actor)
      .latestPrunedOffset(),
    120,
  );
});

test("recordTimeToOffset() returns the offset, and sends record-time and synchronizer-id", async () => {
  const exchange = fixture("ledger/convert-record-time");
  const fake = replay(exchange);
  const recordTime = exchange.request.query?.["record-time"] ?? "";
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).recordTimeToOffset(sync, recordTime), { kind: "offset", offset: 324 });
  assert.equal(fake.seen[0]?.url.searchParams.get("record-time"), recordTime);
  assert.equal(fake.seen[0]?.url.searchParams.get("synchronizer-id"), sync);
});

test("recordTimeToOffset() for a time before the participant joined returns offset 1, as the spike found", async () => {
  const fake = replay(fixture("ledger/convert-record-time-before-join"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).recordTimeToOffset(sync, "2000-01-01T00:00:00Z"), { kind: "offset", offset: 1 });
});

test("recordTimeToOffset() reports RECORD_TIME_NOT_OBSERVED_YET as not-observed-yet", async () => {
  const fake = replay(fixture("ledger/convert-record-time-not-observed"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).recordTimeToOffset(sync, "2100-01-01T00:00:00Z"), { kind: "not-observed-yet" });
});

test("recordTimeToOffset() reports RECORD_TIME_NOT_FOUND as not-found", async () => {
  const fake = replay(fixture("ledger/convert-record-time-not-found"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", actor).recordTimeToOffset(sync, "2026-11-30T17:00:00Z"), { kind: "not-found" });
});

test("recordTimeToOffset() lets other errors through: a reader must not guess", async () => {
  const fake = replay({ request: { method: "GET", path: "/v2/state/convert-record-time-to-offset" }, response: fixture("ledger/permission-denied").response });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", actor).recordTimeToOffset(sync, "2026-11-30T18:00:00Z"), (error: unknown) => {
    return error instanceof NodeError && error.reason === "unauthorized";
  });
});
