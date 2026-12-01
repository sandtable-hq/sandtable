import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerRight } from "@sandtable/model";
import { describeAbility, describeRight, formatRight, grantsOf, parseRight, parseRightKind, revokeEffects, RIGHT_KINDS, uniqueRights } from "./rights.ts";

const ALICE = "alice::1220aa";

test("a right is read in the spec's, the CLI's, and upstream's spelling", () => {
  for (const text of ["actAs", "act-as", "CanActAs", "act_as", "ACT AS", "can-act-as"]) assert.equal(parseRightKind(text), "actAs", text);
  assert.equal(parseRightKind("read-as-any-party"), "readAsAnyParty");
  assert.equal(parseRightKind("ParticipantAdmin"), "participantAdmin");
  assert.equal(parseRightKind("idp-admin"), "identityProviderAdmin");
  assert.equal(parseRightKind("fly"), null);
});

test("a party right keeps a party id with its colons whole", () => {
  assert.deepEqual(parseRight(`actAs:${ALICE}`), { ok: true, right: { kind: "actAs", party: ALICE } });
  assert.deepEqual(parseRight("read-as: alice "), { ok: true, right: { kind: "readAs", party: "alice" } });
  assert.deepEqual(parseRight("execute-as", "alice"), { ok: true, right: { kind: "executeAs", party: "alice" } });
  assert.deepEqual(parseRight("participantAdmin"), { ok: true, right: { kind: "participantAdmin" } });
});

test("a right is refused with a reason when it is not one, misses its party, or names one it cannot take", () => {
  const unknown = parseRight("fly:alice");
  assert.ok(!unknown.ok && /"fly" is not a right/.test(unknown.error));
  const noParty = parseRight("actAs");
  assert.ok(!noParty.ok && /needs a party/.test(noParty.error));
  const extra = parseRight("readAsAnyParty:alice");
  assert.ok(!extra.ok && /names none/.test(extra.error));
});

test("every right's text form reads back as the same right", () => {
  const rights: LedgerRight[] = RIGHT_KINDS.map((kind) => (kind === "actAs" || kind === "readAs" || kind === "executeAs" ? { kind, party: ALICE } : { kind }));
  for (const right of rights) assert.deepEqual(parseRight(formatRight(right)), { ok: true, right });
  assert.equal(uniqueRights([...rights, ...rights]).length, rights.length);
});

test("rights and abilities read as plain words, with the party named as asked", () => {
  const name = (party: string) => (party === ALICE ? "alice" : party);
  assert.equal(describeRight({ kind: "actAs", party: ALICE }, name), "act as alice");
  assert.equal(describeRight({ kind: "readAsAnyParty" }), "read as any party");
  assert.equal(describeAbility({ kind: "executeAs", party: ALICE }, name), "execute prepared transactions as alice");
  assert.match(describeAbility({ kind: "participantAdmin" }), /administer the participant/);
});

test("what a right allows follows the Ledger API's documents, and marks what is only assumed", () => {
  const actAs: LedgerRight = { kind: "actAs", party: ALICE };
  const readAs: LedgerRight = { kind: "readAs", party: ALICE };
  const executeAs: LedgerRight = { kind: "executeAs", party: ALICE };
  assert.deepEqual(grantsOf([actAs], readAs), [{ right: actAs, basis: "documented" }]);
  assert.deepEqual(grantsOf([actAs], executeAs), [{ right: actAs, basis: "documented" }]);
  // Reading does not let a user act or execute.
  assert.deepEqual(grantsOf([readAs], actAs), []);
  assert.deepEqual(grantsOf([readAs], executeAs), []);
  // Execute-as does not include reading.
  assert.deepEqual(grantsOf([executeAs], readAs), []);
  // Admin rights do not include acting or reading as a party.
  assert.deepEqual(grantsOf([{ kind: "participantAdmin" }], readAs), []);
  assert.deepEqual(grantsOf([{ kind: "readAsAnyParty" }], readAs), [{ right: { kind: "readAsAnyParty" }, basis: "documented" }]);
  assert.deepEqual(grantsOf([{ kind: "actAsAnyParty" }], actAs), [{ right: { kind: "actAsAnyParty" }, basis: "documented" }]);
  assert.deepEqual(grantsOf([{ kind: "actAsAnyParty" }], readAs), [{ right: { kind: "actAsAnyParty" }, basis: "assumed" }]);
  assert.deepEqual(grantsOf([{ kind: "actAsAnyParty" }], { kind: "readAsAnyParty" }), [{ right: { kind: "actAsAnyParty" }, basis: "assumed" }]);
  // A right for another party allows nothing for this one, and the strongest basis comes first.
  assert.deepEqual(grantsOf([{ kind: "actAs", party: "bob::1220bb" }], readAs), []);
  assert.deepEqual(
    grantsOf([{ kind: "actAsAnyParty" }, readAs, actAs], readAs).map((grant) => grant.basis),
    ["direct", "documented", "assumed"],
  );
});

test("revoking says what is lost and what other rights still allow", () => {
  const actAs: LedgerRight = { kind: "actAs", party: ALICE };
  const readAs: LedgerRight = { kind: "readAs", party: ALICE };
  const [act] = revokeEffects([actAs, readAs], [actAs]);
  assert.equal(act?.held, true);
  assert.deepEqual(act?.lost, [actAs, { kind: "executeAs", party: ALICE }]);
  assert.deepEqual(act?.kept, [{ ability: readAs, through: [{ right: readAs, basis: "direct" }] }]);

  const [read] = revokeEffects([actAs, readAs], [readAs]);
  assert.deepEqual(read?.lost, []);
  assert.deepEqual(read?.kept, [{ ability: readAs, through: [{ right: actAs, basis: "documented" }] }]);

  const [missing] = revokeEffects([readAs], [{ kind: "participantAdmin" }]);
  assert.deepEqual(missing, { right: { kind: "participantAdmin" }, held: false, lost: [], kept: [] });
});
