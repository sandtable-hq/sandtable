import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, NodeError, READER_USER, RouteError } from "@sandtable/model";
import { deleteStatement } from "../shared/statements.ts";
import { deleteUser } from "./delete.ts";
import permissionsModule from "./index.ts";
import { harness } from "./testing/harness.ts";
import { listUsers } from "./users.ts";

test("deleting without confirm deletes nothing and says what would stop working", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const preview = await deleteUser({ user: "alice-app", on: "bank-a" }, h.ctx);
  assert.equal(preview.applied, false);
  assert.equal(preview.existed, true);
  assert.deepEqual(preview.rights, [{ kind: "actAs", party: h.parties.alice }]);
  assert.deepEqual(preview.stopsWorking, [
    "Every request made with alice-app's token on bank-a will be refused, because the node will no longer know the user.",
    "Commands alice-app submits as alice on bank-a will be refused.",
    "Reads as alice with alice-app's token on bank-a will be refused.",
    "alice-app can no longer execute prepared transactions as alice on bank-a.",
  ]);
  assert.equal(preview.statement.at(-1), "Nothing was deleted yet. Confirm to delete.");
  assert.ok(!h.nodes.callLog().includes("ledger bank-a deleteUser"));
  assert.deepEqual(h.events, []);
  // The user still works.
  assert.ok((await h.nodes.ledger("bank-a", { userId: "alice-app" }).participantId()).startsWith("bank-a::"));
});

test("deleting with confirm deletes the user and its rights, and its token stops working", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "readAsAnyParty" }] }] });
  const result = await deleteUser({ user: "alice-app", on: "bank-a", confirm: true }, h.ctx);
  assert.equal(result.applied, true);
  assert.ok(result.stopsWorking.some((line) => /participant-wide reads/.test(line)));
  assert.ok(!result.statement.some((line) => /still lists/.test(line)));
  assert.deepEqual(h.events, [{ topic: "permissions/users", data: { unit: "bank-a", userId: "alice-app" } }]);
  assert.match(h.logs.join("\n"), /deleted user alice-app on bank-a/);
  await assert.rejects(
    h.nodes.ledger("bank-a", { userId: "alice-app" }).participantId(),
    (error: unknown) => error instanceof NodeError && error.reason === "unauthorized",
  );
  const { units } = await listUsers(h.ctx, "bank-a");
  assert.ok(units[0]?.status === "ok" && !units[0].users.some((user) => user.id === "alice-app"));
  // Every call was made as the admin user.
  assert.ok(h.nodes.calls.filter((call) => call.api === "ledger" && call.method !== "participantId").every((call) => call.actor === ADMIN_USER));

  // Again: nothing to delete, and nothing is sent.
  const again = await deleteUser({ user: "alice-app", on: "bank-a", confirm: "true" }, h.ctx);
  assert.equal(again.existed, false);
  assert.equal(again.applied, false);
  assert.deepEqual(again.statement, ['bank-a has no user "alice-app". Nothing to delete.']);
  assert.equal(h.nodes.callLog().filter((line) => line === "ledger bank-a deleteUser").length, 1);
});

test("Sandtable's own users and the validator's wallet user are never deleted from here", async () => {
  const h = harness({ users: [{ id: "bank-a", on: "bank-a", rights: [] }] });
  for (const user of [ADMIN_USER, READER_USER, "bank-a"]) {
    await assert.rejects(
      deleteUser({ user, on: "bank-a", confirm: true }, h.ctx),
      (error: unknown) => error instanceof RouteError && error.code === "invalid-request" && /is not deleted here/.test(error.message),
      user,
    );
  }
  assert.ok(!h.nodes.callLog().some((line) => line.endsWith("deleteUser")));
  const { units } = await listUsers(h.ctx, "bank-a");
  const listed = units[0]?.status === "ok" ? units[0].users : [];
  assert.deepEqual(
    listed.filter((user) => !user.deletable).map((user) => [user.id, user.notDeletable?.split(".")[0]]),
    [
      ["bank-a", "It is the wallet user of bank-a's validator app"],
      [ADMIN_USER, "It is a user Sandtable needs"],
      [READER_USER, "It is a user Sandtable needs"],
    ],
  );
});

test("a user the seed declares is said to come back only with a network made from the spec", async () => {
  const h = harness({
    seedParties: [{ alias: "alice", on: "bank-a" }],
    seedUsers: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
    record: ["alice"],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }],
  });
  const preview = await deleteUser({ user: "alice-app", on: "bank-a" }, h.ctx);
  assert.equal(preview.inSpec, true);
  assert.ok(preview.statement.some((line) => /does not create it again by itself/.test(line)));
  assert.ok(preview.statement.includes("Nothing is written into the spec."));
});

test("a node that cannot be reached is an error, never a user that does not exist", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  h.nodes.setParticipantStatus("bank-a", "down");
  await assert.rejects(
    deleteUser({ user: "alice-app", on: "bank-a" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "node-unreachable",
  );
  h.nodes.setParticipantStatus("bank-a", "up");
  h.nodes.failNext({ api: "ledger", unit: "bank-a", method: "deleteUser", reason: "unreachable" });
  await assert.rejects(
    deleteUser({ user: "alice-app", on: "bank-a", confirm: true }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "node-unreachable",
  );
});

test("a user deleted by someone else meanwhile counts as deleted", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  h.nodes.failNext({ api: "ledger", unit: "bank-a", method: "deleteUser", reason: "not-found", code: "USER_NOT_FOUND" });
  const result = await deleteUser({ user: "alice-app", on: "bank-a", confirm: true }, h.ctx);
  assert.equal(result.applied, true);
  assert.ok(
    result.statement.some((line) => /still lists alice-app/.test(line)),
    "the fake still has it, and the answer says so",
  );
});

test("the statement for a user without rights and with a primary party", () => {
  const { stopsWorking, statement } = deleteStatement("app", "bank-a", [], { primaryParty: "alice::1220", name: () => "alice" });
  assert.equal(stopsWorking.length, 1);
  assert.ok(statement.includes("app has no rights on bank-a, so only its token stops being accepted."));
  assert.ok(statement.includes("Its primary party, alice, is no longer set for it. The party itself stays."));
});

test("the module serves the delete route with its body schema", async () => {
  const module = permissionsModule;
  const route = module.routes.find((candidate) => candidate.path === "/api/permissions/users/delete");
  assert.equal(route?.method, "POST");
  assert.equal(route?.body?.safeParse({ user: "alice-app", on: "bank-a", confirm: "yes" }).success, false);
  assert.equal(route?.body?.safeParse({ user: "alice-app", on: "bank-a", confirm: "true" }).success, true);
});
