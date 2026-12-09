import assert from "node:assert/strict";
import { test } from "node:test";
import { inWords, legAction, legSentence, LEG_ROW, OPEN_STEP_WIDTH, STEP_CARD, stepCardLayout, stepFacts } from "./step-card.ts";

test("each count says what it counts, from right to left as the card draws them, the legs count rightmost", () => {
  assert.deepEqual(stepFacts({ conditions: 2, legs: 3, disclosed: 3, seenBy: 4 }), [
    { icon: "workflow", count: 3, label: "3 legs in this step's transaction" },
    { icon: "filter", count: 2, label: "2 conditions to match this step" },
    { icon: "contract-in", count: 3, label: "3 contracts taken in disclosed" },
    { icon: "eye", count: 4, label: "4 roles expected to see it" },
  ]);
});

test("a count of one is singular", () => {
  assert.deepEqual(
    stepFacts({ conditions: 1, legs: 1, disclosed: 1, seenBy: 1 }).map((fact) => fact.label),
    ["1 leg in this step's transaction", "1 condition to match this step", "1 contract taken in disclosed", "1 role expected to see it"],
  );
});

test("a count of zero, null, or none at all is left out", () => {
  assert.deepEqual(stepFacts({ legs: 0, disclosed: null, seenBy: 2 }), [{ icon: "eye", count: 2, label: "2 roles expected to see it" }]);
  assert.deepEqual(stepFacts({}), []);
});

test("a closed card keeps its size; an open one is wider and grows a row per leg, with the counts under the legs", () => {
  assert.deepEqual(stepCardLayout(0), { width: STEP_CARD.width, height: STEP_CARD.height, legsTop: null, rule: 76, footer: 92 });
  const open = stepCardLayout(3);
  assert.equal(open.width, OPEN_STEP_WIDTH);
  assert.equal(open.legsTop, 80);
  assert.equal(open.rule, 80 + 3 * LEG_ROW + 4);
  assert.deepEqual([open.footer - open.rule, open.height - open.rule], [16, 32], "the actor and the counts sit as they do on a closed card");
  assert.equal(stepCardLayout(4).height - open.height, LEG_ROW);
});

test("a leg's action is a verb and a short name: a template loses its module", () => {
  assert.deepEqual(legAction("create", "OpenZeppelin.AsyncVaultV1:DepositRequest"), { verb: "creates", name: "DepositRequest" });
  assert.deepEqual(legAction("exercise", "AllocationFactory_Allocate"), { verb: "exercises", name: "AllocationFactory_Allocate" });
  assert.deepEqual(legAction("exercise", null), { verb: "exercises", name: "" });
});

test("a leg as a sentence names who acts, what it does, and who sees it", () => {
  assert.equal(
    legSentence({ title: "Escrow and receipt", kind: "exercise", action: "AllocationFactory_Allocate" }, "Investor", "Investor", ["Investor", "USDX issuer"]),
    "Escrow and receipt: Investor exercises AllocationFactory_Allocate. Seen by Investor and USDX issuer.",
  );
  assert.equal(
    legSentence({ title: "Deposit request", kind: "create", action: "OpenZeppelin.AsyncVaultV1:DepositRequest" }, "Investor", "Investor", [
      "Investor",
      "Vault admin",
      "Operator",
    ]),
    "Deposit request: Investor creates DepositRequest. Seen by Investor, Vault admin, and Operator.",
  );
  assert.equal(legSentence({ title: "Leg", kind: "exercise", action: "Go" }, null, null, []), "Leg: exercises Go.");
});

test("a leg that acts as another role says that role submits nothing", () => {
  assert.equal(
    legSentence({ title: "Gate checks the permit", kind: "exercise", action: "DepositGate_Check" }, "Vault admin", "Investor", ["Investor", "Vault admin"]),
    "Gate checks the permit: exercises DepositGate_Check as Vault admin. Investor submits the transaction, and Vault admin's authority comes from its signature on a contract the transaction exercises. Seen by Investor and Vault admin.",
  );
});

test("a list in words", () => {
  assert.deepEqual([inWords([]), inWords(["A"]), inWords(["A", "B"]), inWords(["A", "B", "C"])], ["", "A", "A and B", "A, B, and C"]);
});
