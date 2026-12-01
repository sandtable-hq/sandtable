import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, type Submission } from "@sandtable/model";
import { accessWith, bodyOf, claimsOf, fixture, hangingFetch, replay, sentBody } from "../test-support.ts";

const alice = "alice::1220aa";
const submission: Submission = {
  actAs: [alice],
  readAs: ["bob::1220bb"],
  commandId: "st-op-7-step-3",
  synchronizerId: null,
  commands: [
    { kind: "create", templateId: "#app:App:Thing", arguments: { owner: alice, n: "0" } },
    { kind: "exercise", templateId: "#app:App:Thing", contractId: "00ab", choice: "Consume", argument: { reason: "test" } },
  ],
};
const submitted = bodyOf<{ transaction: { updateId: string; offset: number } }>("ledger/submit").transaction;

test("submit() sends the commands as the actor and returns the transaction as the acting parties see it", async () => {
  const fake = replay(fixture("ledger/submit"));
  const update = await accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission);
  assert.equal(update.header.updateId, submitted.updateId);
  assert.equal(update.header.offset, submitted.offset);
  assert.equal(update.header.commandId, "st-op-7-step-3");
  assert.equal(update.header.paidTrafficCost, 3870);
  assert.equal(update.events[0]?.kind, "created");

  const seen = fake.seen[0];
  assert.equal(seen?.url.pathname, "/v2/commands/submit-and-wait-for-transaction");
  assert.equal(claimsOf(seen?.headers.get("authorization") ?? null).sub, "alice-app");
  const body = seen?.body as {
    commands: Record<string, unknown>;
    transactionFormat: { eventFormat: { filtersByParty: Record<string, unknown> }; transactionShape: string };
  };
  assert.deepEqual(body.commands, {
    commands: [
      { CreateCommand: { templateId: "#app:App:Thing", createArguments: { owner: alice, n: "0" } } },
      { ExerciseCommand: { templateId: "#app:App:Thing", contractId: "00ab", choice: "Consume", choiceArgument: { reason: "test" } } },
    ],
    commandId: "st-op-7-step-3",
    actAs: [alice],
    readAs: ["bob::1220bb"],
    userId: "alice-app",
  });
  assert.deepEqual(Object.keys(body.transactionFormat.eventFormat.filtersByParty), [alice]);
  assert.equal(body.transactionFormat.transactionShape, "TRANSACTION_SHAPE_LEDGER_EFFECTS");
});

test("submit() names the synchronizer when given", async () => {
  const fake = replay(fixture("ledger/submit"));
  await accessWith(fake.fetch)
    .ledger("bank-a", { userId: "alice-app" })
    .submit({ ...submission, synchronizerId: "global-domain::1220cc" });
  assert.equal(sentBody<{ commands: { synchronizerId: string } }>(fake).commands.synchronizerId, "global-domain::1220cc");
});

test("submit() with a command id already used returns the earlier transaction, read at the completion offset", async () => {
  const fake = replay(fixture("ledger/submit-duplicate"), fixture("ledger/submit-earlier"));
  const update = await accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission);
  assert.equal(update.header.updateId, submitted.updateId);
  const lookup = fake.seen[1];
  assert.equal(lookup?.url.pathname, "/v2/updates/update-by-offset");
  assert.equal(sentBody<{ offset: number }>(fake, 1).offset, 345);
  assert.equal(claimsOf(lookup?.headers.get("authorization") ?? null).sub, "alice-app");
});

test("submit() reports a duplicate as a conflict when the earlier transaction cannot be read", async () => {
  const fake = replay(fixture("ledger/submit-duplicate"), {
    request: { method: "POST", path: "/v2/updates/update-by-offset" },
    response: fixture("ledger/permission-denied").response,
  });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission), { reason: "conflict", code: "DUPLICATE_COMMAND" });
});

test("submit() reports a duplicate without a completion offset as a conflict", async () => {
  const duplicate = fixture("ledger/submit-duplicate");
  const body = duplicate.response.body as { context: Record<string, string> };
  const { completion_offset: _dropped, ...context } = body.context;
  const fake = replay({ ...duplicate, response: { ...duplicate.response, body: { ...body, context } } });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission), { reason: "conflict", code: "DUPLICATE_COMMAND" });
  assert.equal(fake.seen.length, 1);
});

test("submit() reports a refusal as rejected with the upstream code", async () => {
  for (const [name, code] of [
    ["ledger/submit-interpretation-error", "DAML_INTERPRETATION_ERROR"],
    ["ledger/submit-contract-not-found", "CONTRACT_NOT_FOUND"],
  ] as const) {
    const fake = replay(fixture(name));
    await assert.rejects(accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission), (error: unknown) => {
      assert.ok(error instanceof NodeError);
      assert.equal(error.reason, "rejected");
      assert.equal(error.code, code);
      return true;
    });
  }
});

test("submit() reports a missing right as unauthorized, not rejected", async () => {
  const fake = replay({
    request: { method: "POST", path: "/v2/commands/submit-and-wait-for-transaction" },
    response: fixture("ledger/permission-denied").response,
  });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).submit(submission), { reason: "unauthorized" });
});

test("submit() waits as long as longTimeoutMs, not the default timeout", async () => {
  const started = Date.now();
  const access = accessWith(hangingFetch, { timeoutMs: 5, longTimeoutMs: 60 });
  await assert.rejects(access.ledger("bank-a", { userId: "alice-app" }).submit(submission), { reason: "unreachable", code: "TIMEOUT" });
  assert.ok(Date.now() - started >= 40);
});
