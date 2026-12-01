import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerRight } from "@sandtable/model";
import { revokeEffects } from "./rights.ts";
import { describeLoss, grantStatement, revokeStatement } from "./statements.ts";

const ALICE = "alice::1220aa";
const name = (party: string) => (party === ALICE ? "alice" : party);
const actAs: LedgerRight = { kind: "actAs", party: ALICE };
const readAs: LedgerRight = { kind: "readAs", party: ALICE };

test("a grant says what the user will be able to do, what it already could, and that the spec is untouched", () => {
  assert.deepEqual(grantStatement("app", "bank-a", [], [actAs], name), [
    "app will be able to submit commands as alice on bank-a.",
    "Act-as includes reading and executing as alice.",
    "Nothing is written into the spec.",
  ]);
  assert.deepEqual(grantStatement("app", "bank-a", [actAs], [actAs, readAs], name), [
    'app already has "act as alice" on bank-a. Nothing changes for it.',
    'app can already read the ledger as alice through "act as alice". Granting "read as alice" on its own keeps it if that right is revoked.',
    "Nothing is written into the spec.",
  ]);
  assert.ok(grantStatement("app", "bank-a", [], [{ kind: "participantAdmin" }]).includes("Participant admin does not let it act or read as any party."));
  assert.deepEqual(grantStatement("app", "bank-a", [], []), []);
});

test("a revoke states what stops working first, then what keeps working and what the spec says", () => {
  const effects = revokeEffects([actAs, readAs], [actAs]);
  const { stopsWorking, statement } = revokeStatement("app", "bank-a", effects, name, () => true);
  assert.deepEqual(stopsWorking, [
    "Commands app submits as alice on bank-a will be refused.",
    "app can no longer execute prepared transactions as alice on bank-a.",
  ]);
  assert.deepEqual(statement, [
    ...stopsWorking,
    'app can still read the ledger as alice through "read as alice".',
    `The spec's seed declares "act as alice" for app. A network made from the spec has it again.`,
  ]);
});

test("every ability has a sentence for its loss", () => {
  const abilities: LedgerRight[] = [
    actAs,
    readAs,
    { kind: "executeAs", party: ALICE },
    { kind: "actAsAnyParty" },
    { kind: "readAsAnyParty" },
    { kind: "executeAsAnyParty" },
    { kind: "participantAdmin" },
    { kind: "identityProviderAdmin" },
  ];
  const lines = abilities.map((ability) => describeLoss("app", ability, "bank-a", name));
  assert.equal(new Set(lines).size, abilities.length);
  for (const line of lines) assert.match(line, /bank-a/);
});
