import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { allocateParty, listParties, partyRow, resolveParties } from "./parties.ts";
import { harness, specOf, stateOf } from "./testing.ts";

const OPERATOR = "st-banka-1::1220bank-a";

test("allocating a party uses its alias as the hint, grants Sandtable's user act-as, and leaves the spec alone", async () => {
  const h = harness();
  const result = await allocateParty({ alias: "alice", on: "bank-a" }, h.ctx);
  assert.equal(result.created, true);
  assert.equal(result.grantedActAsTo, "ledger-api-user");
  assert.match(result.party.id, /^alice::/);
  assert.equal(result.party.alias, "alice");
  assert.equal(result.party.inSpec, false);
  assert.equal(result.party.adoptable, true);
  const node = h.nodes["bank-a"]!;
  assert.deepEqual(node.calls, ["parties", "allocateParty", "parties"]);
  assert.ok(node.users.get("ledger-api-user")?.rights.some((right) => right.kind === "actAs" && right.party === result.party.id));
  assert.deepEqual(h.events[0], { topic: "deploy/parties", data: { unit: "bank-a", party: result.party.id } });
  assert.equal(h.changes.length, 0);
});

test("allocating again finds the party by its hint, allocates nothing, and grants act-as when it is missing", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220old", local: true });
  const result = await allocateParty({ alias: "alice", on: "bank-a" }, h.ctx);
  assert.equal(result.created, false);
  assert.equal(result.party.id, "alice::1220old");
  assert.equal(result.grantedActAsTo, "ledger-api-user");
  assert.ok(!h.nodes["bank-a"]!.calls.includes("allocateParty"));
  assert.match(result.notes.join("\n"), /already hosts alice::1220old/);

  const again = await allocateParty({ alias: "alice", on: "bank-a" }, h.ctx);
  assert.equal(again.grantedActAsTo, null);
});

test("a party whose alias the spec places on the validator is in the spec, and one placed elsewhere cannot be added", async () => {
  const spec = specOf({
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "bob", on: "bank-b" },
      ],
    },
  });
  const h = harness({ spec });
  const alice = await allocateParty({ alias: "alice", on: "bank-a" }, h.ctx);
  assert.equal(alice.party.inSpec, true);
  assert.match(alice.notes.join("\n"), /is in the spec on bank-a/);
  const bob = await allocateParty({ alias: "bob", on: "bank-a" }, h.ctx);
  assert.equal(bob.party.inSpec, false);
  assert.equal(bob.party.adoptable, false);
  assert.match(bob.party.notAdoptable ?? "", /already declared on bank-b/);
});

test("a validator that is not one is refused", async () => {
  const h = harness();
  await assert.rejects(allocateParty({ alias: "alice", on: "global" }, h.ctx), /sv unit/);
  await assert.rejects(allocateParty({ alias: "alice", on: "bank-z" }, h.ctx), /not a unit/);
});

test("party rows follow state first, then the hint, and never offer the operator party", () => {
  const spec = specOf({ seed: { parties: [{ alias: "alice", on: "bank-a" }] } });
  const recorded = stateOf({ "bank-a": { parties: { alice: "alice::1220new" }, operatorParty: OPERATOR } });
  // State recorded another party for the alias, so this older one with the same hint is not it.
  assert.equal(partyRow("bank-a", "alice::1220old", spec, recorded).inSpec, false);
  assert.equal(partyRow("bank-a", "alice::1220new", spec, recorded).inSpec, true);
  assert.equal(partyRow("bank-a", "alice::1220old", spec, stateOf()).inSpec, true);
  const operator = partyRow("bank-a", OPERATOR, spec, recorded);
  assert.equal(operator.adoptable, false);
  assert.match(operator.notAdoptable ?? "", /operator party/);
  // Before state records the identity, the operator party is known by the hint the validator gets.
  assert.equal(partyRow("bank-a", "st-banka-1::1220", spec, stateOf()).adoptable, false);
  const odd = partyRow("bank-a", "9lives::1220", spec, recorded);
  assert.equal(odd.alias, null);
  assert.equal(odd.adoptable, false);
});

test("the party list reports every validator, with unknown for one that cannot be read and the spec's missing aliases", async () => {
  const spec = specOf({
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "carol", on: "bank-a" },
      ],
    },
  });
  const h = harness({ spec });
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true }, { party: "remote::1220", local: false });
  h.nodes["bank-b"]!.failures.parties = new NodeError("unreachable", "connection refused");
  const { units } = await listParties(h.ctx);
  const [a, b] = units;
  assert.ok(a?.status === "ok");
  assert.deepEqual(
    a.parties.map((party) => [party.id, party.inSpec]),
    [
      ["alice::1220", true],
      ["st-banka-1::1220bank-a", false],
    ],
  );
  assert.deepEqual(a.missing, ["carol"]);
  assert.deepEqual(b, { unit: "bank-b", status: "unknown", reason: "unreachable: connection refused" });
});

test("aliases resolve from state, then by hint, and every unknown one is reported at once", async () => {
  const h = harness({ state: stateOf({ "bank-a": { parties: { alice: "alice::1220state" } } }) });
  h.nodes["bank-a"]!.parties.push({ party: "bob::1220", local: true });
  const ledger = h.ctx.nodes.ledger("bank-a", { userId: "ledger-api-user" });
  assert.deepEqual(await resolveParties(["alice", "bob", "x::1220"], "bank-a", h.ctx, ledger), ["alice::1220state", "bob::1220", "x::1220"]);
  await assert.rejects(resolveParties(["carol", "dave"], "bank-a", h.ctx, ledger), /No parties have the alias "carol", "dave" on bank-a/);
});
