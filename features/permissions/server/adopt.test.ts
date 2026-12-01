import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, RouteError } from "@sandtable/model";
import { adoptUser } from "./adopt.ts";
import { listUsers } from "./users.ts";
import { harness } from "./testing/harness.ts";

test("adding a user to the spec previews the party it names and the user, and writes nothing", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }, { kind: "readAsAnyParty" }] }] });
  const preview = await adoptUser({ user: "alice-app", on: "bank-a", preview: true }, h.ctx);
  assert.deepEqual(preview.changes, [
    { op: "adopt-party", party: { alias: "alice", on: "bank-a" } },
    { op: "adopt-user", user: { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }] } },
  ]);
  assert.equal(preview.plan, null);
  assert.deepEqual(h.changes, []);
});

test("adding a user writes the changes against the current revision and returns the plan", async () => {
  const h = harness({
    seedParties: [{ alias: "alice", on: "bank-a" }],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }] }],
  });
  const result = await adoptUser({ user: "alice-app", on: "bank-a" }, h.ctx);
  // alice is in the spec already, so only the user is added.
  assert.deepEqual(h.changes, [
    { baseRevision: h.snapshot.specRevision, changes: [{ op: "adopt-user", user: { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] } }] },
  ]);
  assert.equal(result.plan?.title, "Add to the spec");
});

test("a user already in the spec is not added again", async () => {
  const h = harness({
    seedUsers: [{ id: "alice-app", on: "bank-a", rights: [] }],
    users: [{ id: "alice-app", on: "bank-a", rights: [] }],
  });
  const result = await adoptUser({ user: "alice-app", on: "bank-a" }, h.ctx);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(h.changes, []);
});

test("a user in the spec with rights its entry lacks: only those are added, merged into the entry", async () => {
  const h = harness({
    seedParties: [{ alias: "alice", on: "bank-a" }],
    seedUsers: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
    record: ["alice"],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ kind: "actAs", party: "alice" }, { kind: "readAsAnyParty" }] }],
  });
  const { units } = await listUsers(h.ctx, "bank-a");
  const view = units[0]?.status === "ok" ? units[0].users.find((user) => user.id === "alice-app") : undefined;
  assert.equal(view?.inSpec, true);
  assert.equal(view?.adoptable, true, "it has a right the spec lacks");
  const result = await adoptUser({ user: "alice-app", on: "bank-a", preview: true }, h.ctx);
  assert.deepEqual(result.changes, [{ op: "adopt-user", user: { id: "alice-app", on: "bank-a", rights: [{ readAsAnyParty: true }] } }]);
  assert.deepEqual(result.summary, ['Adds 1 right to the seed.users entry for "alice-app" on bank-a']);
});

test("a user's primary party goes into its entry, with its party when the spec lacks it", async () => {
  const h = harness({
    allocate: [
      { alias: "alice", on: "bank-a" },
      { alias: "carol", on: "bank-a" },
    ],
  });
  h.nodes.createUser("bank-a", "carol-app", [{ kind: "readAs", party: h.parties.alice ?? "" }], h.parties.carol ?? null);
  const result = await adoptUser({ user: "carol-app", on: "bank-a", preview: true }, h.ctx);
  assert.deepEqual(result.changes, [
    { op: "adopt-party", party: { alias: "alice", on: "bank-a" } },
    { op: "adopt-party", party: { alias: "carol", on: "bank-a" } },
    { op: "adopt-user", user: { id: "carol-app", on: "bank-a", rights: [{ readAs: "alice" }], primaryParty: "carol" } },
  ]);
  assert.ok(result.summary.includes('Adds the user "carol-app" on bank-a with 1 right, and "carol" as its primary party to seed.users'));
});

test("a primary party the spec cannot express is left out, and the answer says why", async () => {
  const h = harness();
  h.nodes.createUser("bank-a", "ops", [], h.nodes.operatorPartyOf("bank-a"));
  const result = await adoptUser({ user: "ops", on: "bank-a", preview: true }, h.ctx);
  assert.deepEqual(result.changes, [{ op: "adopt-user", user: { id: "ops", on: "bank-a", rights: [] } }]);
  assert.ok(result.summary.some((line) => /primary party is not recorded: It is the validator's operator party/.test(line)));
});

test("users the spec cannot hold are refused with the reason", async () => {
  const h = harness({ users: [{ id: "spy", on: "bank-a", rights: [{ kind: "readAs", party: "bob" }] }] });
  await assert.rejects(
    adoptUser({ user: ADMIN_USER, on: "bank-a" }, h.ctx),
    (error: unknown) => error instanceof RouteError && /creates this user for itself/.test(error.message),
  );
  await assert.rejects(
    adoptUser({ user: "spy", on: "bank-a" }, h.ctx),
    (error: unknown) => error instanceof RouteError && /not hosted on bank-a/.test(error.message),
  );
  await assert.rejects(adoptUser({ user: "ghost", on: "bank-a" }, h.ctx), (error: unknown) => error instanceof RouteError && error.code === "not-found");
});

test("a refused change keeps the network service's code", async () => {
  const h = harness({ users: [{ id: "alice-app", on: "bank-a", rights: [] }] });
  h.ctx.network.change = async () => {
    const error = new Error("the spec changed since") as Error & { code: string };
    error.name = "ServiceError";
    error.code = "stale-revision";
    throw error;
  };
  await assert.rejects(
    adoptUser({ user: "alice-app", on: "bank-a", baseRevision: "old" }, h.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "stale-revision",
  );
});
