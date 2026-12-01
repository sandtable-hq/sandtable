import assert from "node:assert/strict";
import { test } from "node:test";
import { READ_PROBES, judge, type ProbeIds, type ReadProbe } from "./read-probes.ts";
import { recordingFetch } from "./recording.ts";
import { accessWith, fixture, replay } from "./test-support.ts";
import { signToken } from "./tokens.ts";

const ids: ProbeIds = {
  validator: "bank-a",
  sv: "global",
  admin: { userId: "ledger-api-user" },
  reader: { userId: "st-reader" },
  synchronizerId: "global-domain::1220",
  ledgerEnd: 331,
  updateId: "1220",
  offset: 324,
  recordTime: "2026-11-30T18:36:37.000289Z",
};

function probe(name: string): ReadProbe {
  const found = READ_PROBES.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no probe ${name}`);
  return found;
}

async function outcomeOf(read: ReadProbe, fetch: Parameters<typeof accessWith>[0]): Promise<{ result: unknown } | { error: unknown }> {
  return read.run({ access: accessWith(fetch), badToken: accessWith(fetch, { secret: "wrong" }) }, ids).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
}

test("a recording replays through the same probe with the same outcome", async () => {
  const recorder = recordingFetch(replay(fixture("ledger/parties-page-1"), fixture("ledger/parties-page-2")).fetch);
  const parties = probe("ledger/parties");
  assert.equal(judge(parties, await outcomeOf(parties, recorder.fetch)), null);
  assert.deepEqual(
    recorder.exchanges.map((exchange) => [exchange.request.method, exchange.request.path, exchange.request.query]),
    [
      ["GET", "/v2/parties", undefined],
      ["GET", "/v2/parties", { pageToken: "cGFnZS0y" }],
    ],
  );
  assert.deepEqual(recorder.exchanges[0]?.response.body, fixture("ledger/parties-page-1").response.body);

  const again = replay(...recorder.exchanges);
  assert.equal(judge(parties, await outcomeOf(parties, again.fetch)), null);
  assert.deepEqual(again.unused(), []);
});

test("a recording keeps JSON request bodies and never a token", async () => {
  const recorder = recordingFetch(replay(fixture("ledger/update-by-id")).fetch);
  const byId = probe("ledger/update-by-id");
  assert.equal(judge(byId, await outcomeOf(byId, recorder.fetch)), null);
  assert.deepEqual(recorder.exchanges[0]?.request.body, {
    updateId: "1220",
    updateFormat: (recorder.exchanges[0]?.request.body as Record<string, unknown> | undefined)?.updateFormat,
  });
  const text = JSON.stringify(recorder.exchanges);
  assert.ok(!text.includes("Bearer"));
  assert.ok(!text.includes(signToken("st-reader")));
});

test("a recording keeps a text answer as text", async () => {
  const recorder = recordingFetch(replay(fixture("splice/sv-readyz")).fetch);
  const ready = probe("splice/sv-readyz");
  assert.equal(judge(ready, await outcomeOf(ready, recorder.fetch)), null);
  assert.equal(recorder.exchanges[0]?.response.body, "");
});

test("judge accepts the expected NodeError and refuses anything else", async () => {
  const badToken = probe("ledger/bad-token");
  assert.equal(judge(badToken, await outcomeOf(badToken, replay(fixture("ledger/unauthenticated")).fetch)), null);
  assert.match(judge(badToken, await outcomeOf(badToken, replay(fixture("ledger/parties-page-2")).fetch)) ?? "", /expected a NodeError "unauthorized"/);
  const beforeJoin = probe("ledger/convert-record-time-before-join");
  assert.equal(judge(beforeJoin, await outcomeOf(beforeJoin, replay(fixture("ledger/convert-record-time-before-join")).fetch)), null);
  assert.match(judge(beforeJoin, await outcomeOf(beforeJoin, replay(fixture("ledger/convert-record-time")).fetch)) ?? "", /expected offset 1/);
});

test("the probes only read", () => {
  // Every probe's calls are reads. A write added here would run against a live network when recording.
  const writes = /allocateParty|createUser|grantRights|revokeRights|uploadDar|submit|issueOnboardingSecret/;
  for (const read of READ_PROBES) assert.doesNotMatch(read.run.toString(), writes, read.name);
});
