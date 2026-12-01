import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_USER, READER_USER, RouteError } from "@sandtable/model";
import type { PartyAccess, UnitAccess } from "../shared/types.ts";
import { listPartyAccess } from "./access.ts";
import { harness } from "./testing/harness.ts";

function unitOf(party: PartyAccess | undefined, unit: string): Extract<UnitAccess, { status: "ok" }> {
  const found = party?.units.find((entry) => entry.unit === unit);
  assert.ok(found?.status === "ok", `${unit} was read: ${JSON.stringify(found)}`);
  return found;
}

const users = [
  { id: "alice-app", on: "bank-a", rights: [{ kind: "actAs" as const, party: "alice" }] },
  { id: "auditor", on: "bank-a", rights: [{ kind: "readAs" as const, party: "alice" }] },
  { id: "watcher", on: "bank-b", rights: [{ kind: "readAs" as const, party: "alice" }] },
];

test("each party lists, per validator, the users that can act, read, or execute as it, and why", async () => {
  const h = harness({ users });
  const result = await listPartyAccess(h.ctx, { party: "alice" });
  assert.equal(result.query, "alice");
  assert.equal(result.parties.length, 1);
  const [alice] = result.parties;
  assert.equal(alice?.id, h.parties.alice);
  assert.deepEqual(alice?.hostedOn, ["bank-a"]);
  const bankA = unitOf(alice, "bank-a");
  assert.equal(bankA.hosted, true);
  assert.deepEqual(
    bankA.users.map((user) => [user.user, user.actAs.length > 0, user.readAs.length > 0, user.executeAs.length > 0]),
    [
      ["alice-app", true, true, true],
      ["auditor", false, true, false],
      [READER_USER, false, true, false],
    ],
  );
  // The admin user administers the participant but holds no right for alice, so it is not listed.
  assert.ok(!bankA.users.some((user) => user.user === ADMIN_USER));
  assert.equal(bankA.users.find((user) => user.user === READER_USER)?.sandtable, true);
  const bankB = unitOf(alice, "bank-b");
  assert.equal(bankB.hosted, false);
  assert.deepEqual(
    bankB.users.map((user) => user.user),
    [READER_USER, "watcher"],
  );
});

test("without a query every party of every validator is listed, hosted ones in validator order", async () => {
  const h = harness({ users });
  const result = await listPartyAccess(h.ctx, {});
  const aliases = result.parties.map((party) => party.alias);
  assert.ok(aliases.indexOf("alice") < aliases.indexOf("bob"));
  // The operator parties are local parties too.
  assert.ok(result.parties.some((party) => party.id === h.nodes.operatorPartyOf("bank-a")));
  const onlyB = await listPartyAccess(h.ctx, { unit: "bank-b" });
  assert.ok(onlyB.parties.every((party) => party.hostedOn.includes("bank-b")));
  assert.ok(onlyB.parties.some((party) => party.alias === "bob"));
});

test("a party is found by id too, and a right naming a party no validator hosts is still listed", async () => {
  const stray = "ghost::1220dead";
  const h = harness({ users: [{ id: "old-app", on: "bank-a", rights: [{ kind: "actAs", party: stray }] }] });
  const byId = await listPartyAccess(h.ctx, { party: h.parties.bob ?? "" });
  assert.equal(byId.parties[0]?.alias, "bob");
  const all = await listPartyAccess(h.ctx, {});
  const ghost = all.parties.find((party) => party.id === stray);
  assert.deepEqual(ghost?.hostedOn, []);
  assert.deepEqual(
    unitOf(ghost, "bank-a").users.map((user) => user.user),
    ["old-app", READER_USER],
  );
});

test("an alias no validator knows is not-found when every validator was read", async () => {
  const h = harness();
  await assert.rejects(listPartyAccess(h.ctx, { party: "carol" }), (error: unknown) => error instanceof RouteError && error.code === "not-found");
});

test("a validator that cannot be read is unknown for every party, and a missing alias is not called absent", async () => {
  const h = harness({ users, record: ["bob"] });
  h.nodes.setParticipantStatus("bank-b", "down");
  const result = await listPartyAccess(h.ctx, { party: "alice" });
  assert.deepEqual(
    result.unknown.map((entry) => entry.unit),
    ["bank-b"],
  );
  const bankB = result.parties[0]?.units.find((entry) => entry.unit === "bank-b");
  assert.equal(bankB?.status, "unknown");

  // bob lives on bank-b, which state recorded, so he is still listed with his access unknown there.
  const bob = await listPartyAccess(h.ctx, { party: "bob" });
  assert.equal(bob.parties[0]?.id, h.parties.bob);
  assert.deepEqual(bob.parties[0]?.hostedOn, []);

  const carol = await listPartyAccess(h.ctx, { party: "carol" });
  assert.deepEqual(carol.parties, []);
  assert.match(carol.notes[0] ?? "", /bank-b could not be read, so it may be hosted there/);
});
