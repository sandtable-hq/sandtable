import assert from "node:assert/strict";
import { test } from "node:test";
import type { PartyAccess, ProofStep, UserView } from "../shared/types.ts";
import {
  accessPhrases,
  accessRows,
  accessSummary,
  checkCreateUserForm,
  checkTryForm,
  describeCreation,
  describeQuestion,
  filterParties,
  grantPreview,
  partyIdHead,
  partyNamer,
  presentStep,
  presentVerdict,
  rightChips,
  tryFormFromSearch,
  tryLink,
} from "./view.ts";

const ALICE = "alice::1220aaaaaaaaaaaaaaaa";
const BOB = "bob::1220bbbbbbbbbbbbbbbb";
const parties = [
  { id: ALICE, alias: "alice" },
  { id: BOB, alias: null },
];
const name = partyNamer(parties);

function user(fields: Partial<UserView> = {}): UserView {
  return {
    id: "alice-app",
    unit: "bank-a",
    primaryParty: null,
    rights: [],
    specOnly: [],
    inSpec: false,
    sandtable: null,
    adoptable: true,
    notAdoptable: null,
    deletable: true,
    notDeletable: null,
    ...fields,
  };
}

test("parties are named by alias, or by a short id", () => {
  assert.equal(name(ALICE), "alice");
  assert.equal(name(BOB), "bob::1220bbbb…");
  assert.equal(name("carol"), "carol");
});

test("rights become chips: in the spec, not in the spec, and declared but missing from the node", () => {
  const chips = rightChips(
    user({
      rights: [
        { right: { kind: "actAs", party: ALICE }, alias: "alice", inSpec: true },
        { right: { kind: "readAsAnyParty" }, alias: null, inSpec: false },
      ],
      specOnly: [
        { spec: { readAs: "alice" }, right: { kind: "readAs", party: ALICE } },
        { spec: { executeAs: "carol" }, right: null },
      ],
    }),
    name,
  );
  assert.deepEqual(
    chips.map((chip) => [chip.label, chip.tone, chip.onNode, chip.revocable]),
    [
      ["act as alice", "ok", true, true],
      ["read as any party", "neutral", true, true],
      ["read as alice", "attention", false, false],
      ["execute as carol", "attention", false, false],
    ],
  );
  assert.match(chips[0]?.title ?? "", /^CanActAs alice::1220/);
  assert.match(chips[3]?.title ?? "", /not on this validator yet/);
  // Sandtable's own users show their rights without a way to revoke them.
  const own = rightChips(user({ id: "st-reader", sandtable: "reads", rights: [{ right: { kind: "readAsAnyParty" }, alias: null, inSpec: false }] }), name);
  assert.equal(own[0]?.revocable, false);
});

test("a verdict and each proof step read as allowed, denied, or unknown, with the node's code", () => {
  assert.deepEqual(presentVerdict("denied"), { label: "Denied", tone: "danger", glyph: "cross" });
  assert.equal(presentVerdict("unknown").tone, "unknown");
  const denied: ProofStep = {
    what: "the ledger end",
    expected: "denied",
    outcome: "denied",
    failure: { reason: "unauthorized", code: "PERMISSION_DENIED", message: "no" },
  };
  assert.deepEqual(presentStep(denied), { label: "Denied", tone: "danger", glyph: "cross", detail: "PERMISSION_DENIED: no", mismatch: false });
  assert.equal(presentStep({ ...denied, expected: "allowed" }).mismatch, true);
  assert.equal(presentStep({ ...denied, outcome: "unknown", failure: { reason: "unreachable", code: null, message: "down" } }).detail, "unreachable: down");
  assert.equal(presentStep({ ...denied, outcome: "unknown" }).mismatch, false);
});

test("the create form checks the id and every right, and says what it creates", () => {
  const bad = checkCreateUserForm({ id: "Alice App", unit: "", rights: "actAs:alice, fly", primaryParty: "" });
  assert.equal(bad.request, null);
  assert.ok(bad.problems.id && bad.problems.unit && bad.problems.rights);
  const good = checkCreateUserForm({ id: "alice-app", unit: "bank-a", rights: "act-as:alice, readAsAnyParty", primaryParty: " alice " });
  assert.deepEqual(good.request, { id: "alice-app", on: "bank-a", rights: ["actAs:alice", "readAsAnyParty"], primaryParty: "alice" });
  assert.match(
    describeCreation({ id: "alice-app", unit: "bank-a", rights: "", primaryParty: "" }, good.rights, name),
    /submit commands as alice; read the ledger as any party/,
  );
  assert.match(describeCreation({ id: "x", unit: "bank-a", rights: "", primaryParty: "" }, [], name), /refused/);
  assert.match(describeCreation({ id: "", unit: "bank-a", rights: "", primaryParty: "" }, [], name), /^Creates the user on bank-a/);
});

test("the grant preview resolves the validator's aliases and says what changes", () => {
  const holder = user({ rights: [{ right: { kind: "actAs", party: ALICE }, alias: "alice", inSpec: false }] });
  const readAlice = grantPreview(holder, { kind: "readAs", party: "alice" }, parties, name);
  assert.deepEqual(readAlice.right, { kind: "readAs", party: ALICE });
  assert.match(readAlice.statement[0] ?? "", /can already read the ledger as alice through "act as alice"/);
  const noParty = grantPreview(holder, { kind: "actAs", party: "" }, parties, name);
  assert.equal(noParty.error, "Choose a party");
  const admin = grantPreview(holder, { kind: "participantAdmin", party: "ignored" }, parties, name);
  assert.deepEqual(admin.right, { kind: "participantAdmin" });
});

test("the try form needs a party for party rights, and links fill it in", () => {
  const form = { unit: "bank-a", user: "alice-app", ability: "readAs" as const, party: "", prove: true };
  assert.equal(checkTryForm(form).problems.party, "Choose a party");
  assert.deepEqual(checkTryForm({ ...form, party: "alice" }).request, { user: "alice-app", on: "bank-a", ability: "readAs", prove: true, party: "alice" });
  assert.deepEqual(checkTryForm({ ...form, ability: "participantAdmin" }).request, {
    user: "alice-app",
    on: "bank-a",
    ability: "participantAdmin",
    prove: true,
  });
  assert.match(
    describeQuestion({ ...form, party: "alice" }, name),
    /^Asks whether alice-app can read the ledger as alice on bank-a, from its rights\. Then reads/,
  );

  const link = tryLink("/permissions", { unit: "bank-a", user: "alice-app", ability: "actAs", party: ALICE });
  assert.equal(link, `/permissions/try?unit=bank-a&user=alice-app&ability=actAs&party=${encodeURIComponent(ALICE)}`);
  assert.deepEqual(tryFormFromSearch(link.slice(link.indexOf("?")), ""), { unit: "bank-a", user: "alice-app", ability: "actAs", party: ALICE, prove: true });
  assert.equal(tryFormFromSearch("?ability=fly", "bank-b").ability, "actAs");
  assert.equal(tryFormFromSearch("", "bank-b").unit, "bank-b");
});

test("the party view filters by text and host, and sums up who has access and where it is unknown", () => {
  const alice: PartyAccess = {
    id: ALICE,
    alias: "alice",
    hostedOn: ["bank-a"],
    inSpec: true,
    units: [
      {
        unit: "bank-a",
        status: "ok",
        hosted: true,
        users: [
          {
            user: "alice-app",
            sandtable: false,
            inSpec: true,
            actAs: [{ right: { kind: "actAs", party: ALICE }, basis: "direct" }],
            readAs: [{ right: { kind: "actAs", party: ALICE }, basis: "documented" }],
            executeAs: [],
          },
          { user: "st-reader", sandtable: true, inSpec: false, actAs: [], readAs: [{ right: { kind: "readAsAnyParty" }, basis: "documented" }], executeAs: [] },
        ],
      },
      { unit: "bank-b", status: "unknown", reason: "down" },
    ],
  };
  const bob: PartyAccess = { id: BOB, alias: null, hostedOn: ["bank-b"], inSpec: false, units: [] };
  assert.deepEqual(filterParties([alice, bob], { text: "ALI", unit: "" }), [alice]);
  assert.deepEqual(filterParties([alice, bob], { text: "", unit: "bank-b" }), [bob]);
  assert.deepEqual(filterParties([alice, bob], { text: "1220bbbb", unit: "" }), [bob]);
  assert.equal(accessSummary(alice), "1 user can act and 2 users can read. Access on bank-b is unknown");
  const [app] = alice.units[0]?.status === "ok" ? alice.units[0].users : [];
  assert.deepEqual(app && accessPhrases(app).map((entry) => entry.what), ["act", "read"]);
  // The party's table: one row per user, the first naming the validator; an unknown validator is
  // one row that says so, never a row that says nobody has access.
  assert.deepEqual(
    accessRows(alice).map((row) => [row.unit, row.kind, row.first]),
    [
      ["bank-a", "user", true],
      ["bank-a", "user", false],
      ["bank-b", "unknown", true],
    ],
  );
  const nobody: PartyAccess = { ...bob, units: [{ unit: "bank-b", status: "ok", hosted: true, users: [] }] };
  assert.deepEqual(
    accessRows(nobody).map((row) => row.kind),
    ["none"],
  );
  assert.equal(partyIdHead(ALICE), "alice::".length + 8);
});
