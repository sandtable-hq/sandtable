import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, READER_USER, RouteError } from "@sandtable/model";
import type { UnitUsersView } from "../shared/types.ts";
import { harness } from "./testing/harness.ts";
import { createUser, listUsers } from "./users.ts";

function okUnit(units: UnitUsersView[], unit: string): Extract<UnitUsersView, { status: "ok" }> {
  const found = units.find((entry) => entry.unit === unit);
  assert.ok(found?.status === "ok", `${unit} was read: ${JSON.stringify(found)}`);
  return found;
}

test("every validator's users are listed with their rights, and Sandtable's own users say why they exist", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }] });
  const { units } = await listUsers(h.ctx, undefined);
  assert.deepEqual(
    units.map((unit) => unit.unit),
    ["bank-a", "bank-b"],
  );
  const bankA = okUnit(units, "bank-a");
  assert.deepEqual(
    bankA.users.map((user) => user.id),
    ["alice-app", ADMIN_USER, READER_USER],
  );
  const app = bankA.users.find((user) => user.id === "alice-app");
  assert.deepEqual(app?.rights, [{ right: { kind: "actAs", party: h.parties.alice }, alias: "alice", inSpec: false }]);
  assert.equal(app?.sandtable, null);
  const admin = bankA.users.find((user) => user.id === ADMIN_USER);
  assert.match(admin?.sandtable ?? "", /admin/);
  assert.equal(admin?.adoptable, false);
  assert.ok(bankA.parties.some((party) => party.alias === "alice"));
  // Every call was made as the admin user.
  assert.ok(h.nodes.calls.filter((call) => call.api === "ledger").every((call) => call.actor === ADMIN_USER));
});

test("a validator that cannot be read is unknown with the reason, never one without users", async () => {
  const h = harness({ intents: { "bank-b": "stopped" } });
  h.nodes.setParticipantStatus("bank-a", "down");
  const { units } = await listUsers(h.ctx, undefined);
  const [bankA, bankB] = units;
  assert.equal(bankA?.status, "unknown");
  assert.match(bankA?.status === "unknown" ? bankA.reason : "", /unreachable/);
  assert.equal(bankB?.status, "unknown");
  assert.match(bankB?.status === "unknown" ? bankB.reason : "", /parked/);
  // The parked validator's participant was not asked.
  assert.ok(!h.nodes.calls.some((call) => call.unit === "bank-b"));
});

test("users and rights the spec declares are marked, and what the node lacks is listed", async () => {
  const h = harness({
    seedParties: [{ alias: "alice", on: "bank-a" }],
    seedUsers: [
      { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }, { readAs: "alice" }] },
      { id: "carol-app", on: "bank-a", rights: [] },
    ],
    users: [
      {
        id: "alice-app",
        on: "bank-a",
        rights: [
          { kind: "actAs", party: "alice" },
          { kind: "readAs", party: "bob" },
        ],
      },
    ],
  });
  const bankA = okUnit((await listUsers(h.ctx, "bank-a")).units, "bank-a");
  const app = bankA.users.find((user) => user.id === "alice-app");
  assert.equal(app?.inSpec, true);
  assert.deepEqual(
    app?.rights.map((right) => [right.right.kind, right.inSpec]),
    [
      ["actAs", true],
      ["readAs", false],
    ],
  );
  assert.deepEqual(app?.specOnly, [{ spec: { readAs: "alice" }, right: { kind: "readAs", party: h.parties.alice } }]);
  assert.deepEqual(bankA.missing, ["carol-app"]);
});

test("a user is adoptable when its rights name parties of its own validator, and says why not otherwise", async () => {
  const h = harness({
    users: [
      { id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] },
      { id: "spy", on: "bank-a", rights: [{ kind: "readAs", party: "bob" }] },
      { id: "idp", on: "bank-a", rights: [{ kind: "identityProviderAdmin" }] },
    ],
  });
  const users = okUnit((await listUsers(h.ctx, "bank-a")).units, "bank-a").users;
  assert.equal(users.find((user) => user.id === "alice-app")?.adoptable, true);
  assert.match(users.find((user) => user.id === "spy")?.notAdoptable ?? "", /not hosted on bank-a/);
  assert.match(users.find((user) => user.id === "idp")?.notAdoptable ?? "", /identity provider admin/);
});

test("listing one validator that is not a validator is refused", async () => {
  const h = harness();
  await assert.rejects(listUsers(h.ctx, "global"), (error: unknown) => error instanceof RouteError && error.code === "invalid-request");
  await assert.rejects(listUsers(h.ctx, "nope"), (error: unknown) => error instanceof RouteError && error.code === "not-found");
});

test("creating a user resolves aliases on its validator, and creating it again grants only what it lacks", async () => {
  const h = harness();
  const first = await createUser({ id: "alice-app", on: "bank-a", rights: "actAs:alice" }, h.ctx);
  assert.equal(first.created, true);
  assert.deepEqual(first.granted, [{ kind: "actAs", party: h.parties.alice }]);
  assert.deepEqual(
    first.user.rights.map((right) => right.right),
    [{ kind: "actAs", party: h.parties.alice }],
  );
  assert.ok(first.statement.some((line) => line.includes("submit commands as alice")));
  assert.deepEqual(h.events, [{ topic: "permissions/users", data: { unit: "bank-a", userId: "alice-app" } }]);

  const second = await createUser({ id: "alice-app", on: "bank-a", rights: ["actAs:alice", "readAsAnyParty"] }, h.ctx);
  assert.equal(second.created, false);
  assert.deepEqual(second.granted, [{ kind: "readAsAnyParty" }]);
  assert.ok(second.statement[0]?.includes("already existed"));
  assert.ok(second.statement.some((line) => line.includes('already has "act as alice"')));
});

test("a user without rights is created, and the answer says every request it makes will be refused", async () => {
  const h = harness();
  const made = await createUser({ id: "nobody", on: "bank-a" }, h.ctx);
  assert.equal(made.created, true);
  assert.deepEqual(made.user.rights, []);
  assert.match(made.statement[0] ?? "", /refused/);
});

test("creating a user refuses Sandtable's own ids and aliases that name no party on the validator", async () => {
  const h = harness();
  await assert.rejects(
    createUser({ id: READER_USER, on: "bank-a" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request",
  );
  await assert.rejects(
    createUser({ id: "x", on: "bank-a", rights: "actAs:carol" }, h.ctx),
    (error: unknown) => error instanceof RouteError && /No party has the alias "carol" on bank-a/.test(error.message),
  );
  // bob is in state on bank-b only once the seed recorded him.
  const recorded = harness({ record: ["bob"] });
  await assert.rejects(
    createUser({ id: "x", on: "bank-a", rights: "readAs:bob" }, recorded.ctx),
    (error: unknown) => error instanceof RouteError && /"bob" is hosted on bank-b: give its party id/.test(error.message),
  );
  const byId = await createUser({ id: "x", on: "bank-a", rights: `readAs:${recorded.parties.bob}` }, recorded.ctx);
  assert.deepEqual(byId.granted, [{ kind: "readAs", party: recorded.parties.bob }]);
});

test("a node that cannot be reached while creating is a node-unreachable route error", async () => {
  const h = harness();
  h.nodes.failNext({ unit: "bank-a", method: "createUser", reason: "unreachable", code: "ECONNREFUSED" });
  await assert.rejects(
    createUser({ id: "alice-app", on: "bank-a" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "node-unreachable",
  );
});
