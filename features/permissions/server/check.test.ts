import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, READER_USER, RouteError } from "@sandtable/model";
import { check } from "./check.ts";
import { harness } from "./testing/harness.ts";

const users = [
  { id: "alice-app", on: "bank-a", rights: [{ kind: "actAs" as const, party: "alice" }] },
  { id: "nobody", on: "bank-a", rights: [] },
  { id: "operator", on: "bank-a", rights: [{ kind: "actAsAnyParty" as const }] },
];

test("a user with act-as is allowed, and the proof read as that user passes", async () => {
  const h = harness({ users });
  const result = await check({ user: "alice-app", on: "bank-a", ability: "act-as", party: "alice", prove: true }, h.ctx);
  assert.equal(result.question, "Can alice-app submit commands as alice on bank-a?");
  assert.equal(result.verdict, "allowed");
  assert.deepEqual(result.grantedBy, [{ right: { kind: "actAs", party: h.parties.alice }, basis: "direct" }]);
  assert.deepEqual(result.party, { id: h.parties.alice, alias: "alice" });
  assert.equal(result.proof?.outcome, "allowed");
  assert.equal(result.proof?.agrees, true);
  assert.deepEqual(
    result.proof?.steps.map((step) => [step.what, step.expected, step.outcome]),
    [
      ["the ledger end", "allowed", "allowed"],
      ["a page of updates as alice, from the ledger end", "allowed", "allowed"],
    ],
  );
  assert.match(result.proof?.covers ?? "", /Acting itself is checked by the node only when a command is submitted/);
  // The proof was made with the user's own token, and nothing was submitted.
  const asUser = h.nodes.calls.filter((call) => call.actor === "alice-app").map((call) => call.method);
  assert.deepEqual(asUser, ["ledgerEnd", "updatesPage"]);
  assert.ok(!h.nodes.calls.some((call) => call.method === "submit"));
});

test("a user without the right is denied, and the proof reports the node's refusal with its code, not an empty read", async () => {
  const h = harness({ users });
  const result = await check({ user: "nobody", on: "bank-a", ability: "readAs:alice", prove: "true" }, h.ctx);
  assert.equal(result.verdict, "denied");
  assert.deepEqual(result.grantedBy, []);
  assert.match(result.reason, /no rights at all/);
  const [signIn, read] = result.proof?.steps ?? [];
  assert.equal(signIn?.outcome, "allowed");
  assert.equal(read?.outcome, "denied");
  assert.equal(read?.expected, "denied");
  assert.deepEqual(read?.failure && { reason: read.failure.reason, code: read.failure.code }, { reason: "unauthorized", code: "PERMISSION_DENIED" });
  assert.equal(result.proof?.outcome, "denied");
  assert.equal(result.proof?.agrees, true);
});

test("a user the validator does not have is denied: the node says USER_NOT_FOUND, and refuses its token", async () => {
  const h = harness();
  const result = await check({ user: "ghost", on: "bank-a", ability: "read-as-any-party", prove: true }, h.ctx);
  assert.equal(result.verdict, "denied");
  assert.equal(result.userExists, false);
  assert.match(result.reason, /USER_NOT_FOUND/);
  assert.equal(result.proof?.steps.length, 1);
  assert.equal(result.proof?.steps[0]?.outcome, "denied");
  assert.equal(result.proof?.steps[0]?.failure?.code, "UNAUTHENTICATED");
  assert.equal(result.proof?.agrees, true);
});

test("reading is allowed through act-as, as documented, and through act-as-any-party, as assumed", async () => {
  const h = harness({ users });
  const documented = await check({ user: "alice-app", on: "bank-a", ability: "readAs", party: "alice" }, h.ctx);
  assert.equal(documented.verdict, "allowed");
  assert.deepEqual(
    documented.grantedBy.map((grant) => grant.basis),
    ["documented"],
  );
  assert.equal(documented.proof, null);

  const assumed = await check({ user: "operator", on: "bank-a", ability: "readAs", party: "alice", prove: true }, h.ctx);
  assert.equal(assumed.verdict, "allowed");
  assert.deepEqual(
    assumed.grantedBy.map((grant) => grant.basis),
    ["assumed"],
  );
  assert.match(assumed.reason, /do not say/);
  // On the fake, as on the node Sandtable expects, the read passes.
  assert.equal(assumed.proof?.agrees, true);
});

test("participant admin is checked by listing users with the user's own token", async () => {
  const h = harness({ users });
  const admin = await check({ user: ADMIN_USER, on: "bank-a", ability: "participant-admin", prove: true }, h.ctx);
  assert.equal(admin.verdict, "allowed");
  assert.equal(admin.proof?.steps[1]?.what, "the list of users");
  assert.equal(admin.proof?.outcome, "allowed");

  const reader = await check({ user: READER_USER, on: "bank-a", ability: "participantAdmin", prove: true }, h.ctx);
  assert.equal(reader.verdict, "denied");
  assert.equal(reader.proof?.outcome, "denied");
  assert.equal(reader.proof?.steps[1]?.failure?.code, "PERMISSION_DENIED");
});

test("execute-as is answered from rights, and the proof only signs in and says why", async () => {
  const h = harness({ users });
  const result = await check({ user: "alice-app", on: "bank-a", ability: "execute-as:alice", prove: true }, h.ctx);
  assert.equal(result.verdict, "allowed");
  assert.deepEqual(
    result.grantedBy.map((grant) => [grant.right.kind, grant.basis]),
    [["actAs", "documented"]],
  );
  assert.equal(result.proof?.steps.length, 1);
  assert.match(result.proof?.covers ?? "", /Execute-as does not include reading/);
});

test("when the rights cannot be read the answer is unknown, never denied", async () => {
  const h = harness({ users });
  h.nodes.failNext({ unit: "bank-a", method: "rights", reason: "unreachable", code: "ECONNREFUSED" });
  const result = await check({ user: "alice-app", on: "bank-a", ability: "actAs:alice" }, h.ctx);
  assert.equal(result.verdict, "unknown");
  assert.equal(result.rights, null);
  assert.equal(result.userExists, null);
  assert.equal(result.failure?.code, "ECONNREFUSED");
});

test("a proof the node answers differently from the rights is flagged, and one it cannot finish is unknown", async () => {
  const h = harness({ users });
  h.nodes.failNext({ unit: "bank-a", method: "updatesPage", reason: "unauthorized", code: "PERMISSION_DENIED" });
  const disagree = await check({ user: "alice-app", on: "bank-a", ability: "readAs:alice", prove: true }, h.ctx);
  assert.equal(disagree.verdict, "allowed");
  assert.equal(disagree.proof?.outcome, "denied");
  assert.equal(disagree.proof?.agrees, false);

  h.nodes.failNext({ unit: "bank-a", method: "updatesPage", reason: "unreachable", code: "TIMEOUT" });
  const unknown = await check({ user: "alice-app", on: "bank-a", ability: "readAs:alice", prove: true }, h.ctx);
  assert.equal(unknown.proof?.outcome, "unknown");
  assert.equal(unknown.proof?.agrees, null);
  assert.equal(unknown.proof?.steps[1]?.failure?.code, "TIMEOUT");
});

test("a check names a real right and a party the validator knows", async () => {
  const h = harness({ users });
  await assert.rejects(
    check({ user: "alice-app", on: "bank-a", ability: "fly" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request",
  );
  await assert.rejects(
    check({ user: "alice-app", on: "bank-a", ability: "act-as" }, h.ctx),
    (error: unknown) => error instanceof RouteError && /needs a party/.test(error.message),
  );
  await assert.rejects(
    check({ user: "alice-app", on: "bank-a", ability: "act-as", party: "carol" }, h.ctx),
    (error: unknown) => error instanceof RouteError && /No party has the alias "carol"/.test(error.message),
  );
});
