import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { createUser, listUsers, specRightsOf } from "./users.ts";
import { partyRow } from "./parties.ts";
import { harness, specOf, stateOf } from "./testing.ts";

test("creating a user resolves aliases into rights and leaves the spec alone", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  const result = await createUser({ id: "alice-app", on: "bank-a", primaryParty: "alice", actAs: "alice", readAs: ["alice"] }, h.ctx);
  assert.equal(result.created, true);
  assert.deepEqual(result.user.rights, [
    { kind: "actAs", party: "alice::1220" },
    { kind: "readAs", party: "alice::1220" },
  ]);
  assert.equal(result.user.primaryParty, "alice::1220");
  assert.equal(result.user.inSpec, false);
  assert.equal(result.user.adoptable, true);
  assert.equal(h.changes.length, 0);
});

test("creating a user that exists grants only the rights it lacks", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  h.nodes["bank-a"]!.users.set("alice-app", { primaryParty: null, rights: [{ kind: "actAs", party: "alice::1220" }] });
  const result = await createUser({ id: "alice-app", on: "bank-a", actAs: "alice", readAs: "alice" }, h.ctx);
  assert.equal(result.created, false);
  assert.deepEqual(result.user.rights, [
    { kind: "actAs", party: "alice::1220" },
    { kind: "readAs", party: "alice::1220" },
  ]);
  await assert.rejects(createUser({ id: "ledger-api-user", on: "bank-a" }, h.ctx), /creates for itself/);
});

test("the user list marks Sandtable's users and the spec's, and reports a validator it cannot read as unknown", async () => {
  const spec = specOf({ seed: { parties: [{ alias: "alice", on: "bank-a" }], users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }] } });
  const h = harness({ spec });
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  h.nodes["bank-a"]!.users.set("alice-app", { primaryParty: null, rights: [{ kind: "actAs", party: "alice::1220" }] });
  h.nodes["bank-b"]!.failures.users = new NodeError("unreachable", "down");
  const { units } = await listUsers(h.ctx);
  const [a, b] = units;
  assert.ok(a?.status === "ok");
  assert.deepEqual(
    a.users.map((user) => [user.id, user.inSpec, user.sandtable, user.adoptable]),
    [
      ["alice-app", true, false, false],
      ["ledger-api-user", false, true, false],
    ],
  );
  assert.equal(b?.status, "unknown");
});

test("rights become spec rights by alias, and parties that are not in the spec yet come along", () => {
  const spec = specOf({ seed: { parties: [{ alias: "alice", on: "bank-a" }] } });
  const state = stateOf();
  const rows = new Map(["alice::1220", "bob::1220", "9x::1220"].map((id) => [id, partyRow("bank-a", id, spec, state)] as const));
  const converted = specRightsOf([{ kind: "actAs", party: "alice::1220" }, { kind: "readAs", party: "bob::1220" }, { kind: "readAsAnyParty" }], "bank-a", rows);
  assert.ok(converted.ok);
  assert.deepEqual(converted.rights, [{ actAs: "alice" }, { readAs: "bob" }, { readAsAnyParty: true }]);
  assert.deepEqual(
    converted.partiesToAdopt.map((row) => row.alias),
    ["bob"],
  );
  assert.equal(specRightsOf([{ kind: "actAs", party: "far::1220" }], "bank-a", rows).ok, false);
  assert.equal(specRightsOf([{ kind: "actAs", party: "9x::1220" }], "bank-a", rows).ok, false);
  assert.equal(specRightsOf([{ kind: "identityProviderAdmin" }], "bank-a", rows).ok, false);
});
