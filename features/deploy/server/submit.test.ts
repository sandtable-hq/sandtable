import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { SubmitRequestSchema } from "../shared/requests.ts";
import { commandOf, submit } from "./submit.ts";
import { harness, memoryDeps } from "./testing.ts";

const TEMPLATE = "#app:Main:Iou";

function withAlice(h: ReturnType<typeof harness>): void {
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true }, { party: "bob::1220", local: true });
}

test("a create resolves aliases, signs as Sandtable's user by default, and returns the transaction", async () => {
  const h = harness();
  withAlice(h);
  const result = await submit(
    { on: "bank-a", actAs: "alice", readAs: "bob, alice", templateId: TEMPLATE, arguments: '{"owner": "alice::1220"}' },
    h.ctx,
    memoryDeps(),
  );
  assert.equal(result.outcome, "committed");
  assert.equal(result.commandId, "cmd-1");
  assert.equal(result.userId, "ledger-api-user");
  assert.deepEqual(result.actAs, ["alice::1220"]);
  // A party in actAs is not repeated in readAs.
  assert.deepEqual(result.readAs, ["bob::1220"]);
  const [sent] = h.nodes["bank-a"]!.submissions;
  assert.deepEqual(sent?.submission, {
    actAs: ["alice::1220"],
    readAs: ["bob::1220"],
    commandId: "cmd-1",
    commands: [{ kind: "create", templateId: TEMPLATE, arguments: { owner: "alice::1220" } }],
    synchronizerId: null,
  });
  assert.deepEqual(sent?.actor, { userId: "ledger-api-user" });
  assert.deepEqual(h.events, [{ topic: "deploy/submissions", data: { unit: "bank-a", commandId: "cmd-1", outcome: "committed" } }]);
});

test("an exercise goes as the chosen user with the given command id", async () => {
  const h = harness();
  withAlice(h);
  const result = await submit(
    {
      on: "bank-a",
      actAs: ["alice::1220"],
      userId: "alice-app",
      templateId: TEMPLATE,
      contractId: "00cid",
      choice: "Transfer",
      arguments: { to: "bob::1220" },
      commandId: "mine",
    },
    h.ctx,
    memoryDeps(),
  );
  assert.equal(result.outcome, "committed");
  const [sent] = h.nodes["bank-a"]!.submissions;
  assert.deepEqual(sent?.actor, { userId: "alice-app" });
  assert.deepEqual(sent?.submission.commands, [
    { kind: "exercise", templateId: TEMPLATE, contractId: "00cid", choice: "Transfer", argument: { to: "bob::1220" } },
  ]);
  assert.equal(sent?.submission.commandId, "mine");
});

test("the node's rejection is the answer, with its reason and code", async () => {
  const h = harness();
  withAlice(h);
  h.nodes["bank-a"]!.failures.submit = new NodeError("rejected", "Interpretation error: assertion failed", "DAML_INTERPRETATION_ERROR");
  const rejected = await submit({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, arguments: {} }, h.ctx, memoryDeps());
  assert.deepEqual(rejected, {
    unit: "bank-a",
    commandId: "cmd-1",
    userId: "ledger-api-user",
    actAs: ["alice::1220"],
    readAs: [],
    outcome: "rejected",
    reason: "rejected",
    code: "DAML_INTERPRETATION_ERROR",
    message: "Interpretation error: assertion failed",
  });

  h.nodes["bank-a"]!.failures.submit = new NodeError("unauthorized", "missing act-as", "PERMISSION_DENIED");
  const denied = await submit({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, arguments: {} }, h.ctx, memoryDeps());
  assert.ok(denied.outcome === "rejected" && denied.reason === "unauthorized");
});

test("a node that cannot be reached leaves the outcome uncertain, with the command id to retry with", async () => {
  const h = harness();
  withAlice(h);
  h.nodes["bank-a"]!.failures.submit = new NodeError("unreachable", "socket hang up");
  const result = await submit({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, arguments: {}, commandId: "retry-me" }, h.ctx, memoryDeps());
  assert.ok(result.outcome === "uncertain");
  assert.equal(result.commandId, "retry-me");
  assert.equal(result.reason, "unreachable");
});

test("bad requests are refused before anything is submitted", async () => {
  const h = harness();
  withAlice(h);
  const deps = memoryDeps();
  await assert.rejects(submit({ on: "bank-a", actAs: "alice", templateId: "Main:Iou", arguments: {} }, h.ctx, deps), /template id is/);
  await assert.rejects(submit({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, arguments: "[1, 2]" }, h.ctx, deps), /must be a JSON object/);
  await assert.rejects(submit({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, arguments: "{oops" }, h.ctx, deps), /not JSON/);
  await assert.rejects(submit({ on: "bank-a", actAs: "carol", templateId: TEMPLATE, arguments: {} }, h.ctx, deps), /No party has the alias "carol"/);
  await assert.rejects(submit({ on: "global", actAs: "alice", templateId: TEMPLATE, arguments: {} }, h.ctx, deps), /sv unit/);
  assert.deepEqual(h.nodes["bank-a"]!.submissions, []);
  assert.equal(SubmitRequestSchema.safeParse({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, choice: "Archive" }).success, false);
  assert.equal(SubmitRequestSchema.safeParse({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, commandId: "bad\nid" }).success, false);
});

test("missing arguments are an empty record, as for a choice without fields", () => {
  assert.deepEqual(commandOf({ on: "bank-a", actAs: "alice", templateId: TEMPLATE, contractId: "00cid", choice: "Archive", arguments: undefined }), {
    kind: "exercise",
    templateId: TEMPLATE,
    contractId: "00cid",
    choice: "Archive",
    argument: {},
  });
});
