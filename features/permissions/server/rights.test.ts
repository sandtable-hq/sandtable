import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, NodeError, READER_USER, RouteError } from "@sandtable/model";
import { grant, revoke } from "./rights.ts";
import { harness } from "./testing/harness.ts";

const create = (party: string) => ({ kind: "create" as const, templateId: "#app:Main:Asset", arguments: { owner: party } });

test("granting act-as lets the user submit as the party, and the answer says so before and after", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  const ledger = h.nodes.ledger("bank-a", { userId: "alice-app" });
  const submission = { actAs: [h.parties.alice ?? ""], readAs: [], commandId: "c1", commands: [create(h.parties.alice ?? "")], synchronizerId: null };
  await assert.rejects(ledger.submit(submission), (error: unknown) => error instanceof NodeError && error.code === "PERMISSION_DENIED");

  const granted = await grant({ user: "alice-app", on: "bank-a", rights: "actAs:alice" }, h.ctx);
  assert.deepEqual(granted.granted, [{ kind: "actAs", party: h.parties.alice }]);
  assert.deepEqual(granted.alreadyHeld, []);
  assert.deepEqual(granted.rights, [{ kind: "actAs", party: h.parties.alice }]);
  assert.equal(granted.statement[0], "alice-app will be able to submit commands as alice on bank-a.");
  assert.ok(granted.statement.includes("Nothing is written into the spec."));
  assert.deepEqual(h.events, [{ topic: "permissions/users", data: { unit: "bank-a", userId: "alice-app" } }]);

  const update = await ledger.submit({ ...submission, commandId: "c2" });
  assert.equal(update.header.kind, "transaction");
});

test("granting a right the user holds changes nothing and publishes nothing", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const result = await grant({ user: "alice-app", on: "bank-a", rights: ["actAs:alice"] }, h.ctx);
  assert.deepEqual(result.granted, []);
  assert.deepEqual(result.alreadyHeld, [{ kind: "actAs", party: h.parties.alice }]);
  assert.match(result.statement[0] ?? "", /already has "act as alice"/);
  assert.deepEqual(h.events, []);
  assert.ok(!h.nodes.callLog().includes("ledger bank-a grantRights"));
});

test("granting a right another right already includes says so", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const result = await grant({ user: "alice-app", on: "bank-a", rights: "read-as:alice" }, h.ctx);
  assert.deepEqual(result.granted, [{ kind: "readAs", party: h.parties.alice }]);
  assert.match(result.statement[0] ?? "", /can already read the ledger as alice through "act as alice"/);
});

test("granting to a user the validator does not have is not-found", async () => {
  const h = harness();
  await assert.rejects(
    grant({ user: "ghost", on: "bank-a", rights: "readAsAnyParty" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "not-found" && /no user "ghost"/.test(error.message),
  );
});

test("revoking without confirm revokes nothing and says what would stop working", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const preview = await revoke({ user: "alice-app", on: "bank-a", rights: "actAs:alice" }, h.ctx);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.revoked, [{ kind: "actAs", party: h.parties.alice }]);
  assert.deepEqual(preview.stopsWorking, [
    "Commands alice-app submits as alice on bank-a will be refused.",
    "Reads as alice with alice-app's token on bank-a will be refused.",
    "alice-app can no longer execute prepared transactions as alice on bank-a.",
  ]);
  assert.equal(preview.statement.at(-1), "Nothing was revoked yet. Confirm to revoke.");
  assert.deepEqual(await h.nodes.ledger("bank-a", { userId: ADMIN_USER }).rights("alice-app"), [{ kind: "actAs", party: h.parties.alice }]);
  assert.ok(!h.nodes.callLog().includes("ledger bank-a revokeRights"));
  assert.deepEqual(h.events, []);
});

test("revoking with confirm removes the right, and the node then refuses the user", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const ledger = h.nodes.ledger("bank-a", { userId: "alice-app" });
  const filter = { kind: "parties" as const, parties: [h.parties.alice ?? ""] };
  await ledger.updatesPage({ afterOffset: 0, maxPageSize: 1, filter });

  const result = await revoke({ user: "alice-app", on: "bank-a", rights: "actAs:alice", confirm: "true" }, h.ctx);
  assert.equal(result.applied, true);
  assert.deepEqual(result.rights, []);
  assert.equal(result.stopsWorking.length, 3);
  assert.deepEqual(h.events, [{ topic: "permissions/users", data: { unit: "bank-a", userId: "alice-app" } }]);
  await assert.rejects(
    ledger.updatesPage({ afterOffset: 0, maxPageSize: 1, filter }),
    (error: unknown) => error instanceof NodeError && error.reason === "unauthorized" && error.code === "PERMISSION_DENIED",
  );
});

test("revoking a right that another right still covers says nothing stops working", async () => {
  const h = harness({
    users: [
      {
        id: "alice-app",
        on: "bank-a",
        rights: [
          { kind: "actAs", party: "alice" },
          { kind: "readAs", party: "alice" },
        ],
      },
    ],
  });
  const preview = await revoke({ user: "alice-app", on: "bank-a", rights: "readAs:alice" }, h.ctx);
  assert.deepEqual(preview.stopsWorking, []);
  assert.equal(preview.statement[0], "Nothing stops working, because the user's other rights allow the same.");
  assert.ok(preview.statement.includes('alice-app can still read the ledger as alice through "act as alice".'));
});

test("revoking a right the user lacks is reported as not held", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  const result = await revoke({ user: "alice-app", on: "bank-a", rights: "participantAdmin", confirm: true }, h.ctx);
  assert.deepEqual(result.revoked, []);
  assert.deepEqual(result.notHeld, [{ kind: "participantAdmin" }]);
  assert.match(result.statement[0] ?? "", /does not have "participant admin"/);
  assert.ok(!h.nodes.callLog().includes("ledger bank-a revokeRights"));
});

test("revoking a right the spec declares says a network made from the spec has it again", async () => {
  const h = harness({
    seedParties: [{ alias: "alice", on: "bank-a" }],
    seedUsers: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }],
  });
  const preview = await revoke({ user: "alice-app", on: "bank-a", rights: "actAs:alice" }, h.ctx);
  assert.ok(preview.statement.includes(`The spec's seed declares "act as alice" for alice-app. A network made from the spec has it again.`));
});

test("Sandtable's own users are never revoked from", async () => {
  const h = harness();
  for (const user of [ADMIN_USER, READER_USER]) {
    await assert.rejects(
      revoke({ user, on: "bank-a", rights: user === ADMIN_USER ? "participantAdmin" : "readAsAnyParty", confirm: true }, h.ctx),
      (error: unknown) => error instanceof RouteError && error.code === "invalid-request" && /Sandtable needs/.test(error.message),
    );
  }
  assert.ok(!h.nodes.callLog().includes("ledger bank-a revokeRights"));
});

test("a node that cannot be reached while granting is node-unreachable", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  h.nodes.failNext({ unit: "bank-a", method: "grantRights", reason: "unreachable" });
  await assert.rejects(
    grant({ user: "alice-app", on: "bank-a", rights: "readAsAnyParty" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "node-unreachable",
  );
});
