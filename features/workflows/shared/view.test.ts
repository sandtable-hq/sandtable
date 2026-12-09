// What the screen draws from a spec: the board, the matrix, and the addresses.

import assert from "node:assert/strict";
import { test } from "node:test";
import { boardOf, dvpWorkflow, matrixCell, matrixColumns, parseWorkflowPath, selectedStep, transactionsHref, workflowPath } from "./index.ts";

test("the board: roles in order with pinned parties, steps with what they do, and dashed ways out", () => {
  const board = boardOf(dvpWorkflow());
  assert.deepEqual(
    board.roles.map((role) => [role.id, role.label, role.party]),
    [
      ["buyer", "Buyer", null],
      ["seller", "Seller", null],
      ["venue", "Venue", "dex-operator"],
      ["cash-registry", "Cash registry", null],
      ["bond-registry", "Bond registry", null],
    ],
  );
  const step = (id: string) => board.steps.find((item) => item.id === id);
  assert.deepEqual(step("trade"), {
    id: "trade",
    title: "Trade agreed",
    kind: "create",
    actor: "venue",
    action: "Dex.Otc:Trade",
    seenBy: 3,
    disclosed: null,
    legs: null,
    conditions: null,
  });
  assert.deepEqual([step("buyer-locks")?.action, step("buyer-locks")?.disclosed], ["AllocationFactory_Allocate", 1]);
  assert.deepEqual([step("settle")?.legs?.length, step("settle")?.disclosed], [2, 2]);
  assert.deepEqual(step("settle")?.legs?.[0], {
    id: "usd-leg",
    title: "USD leg",
    kind: "exercise",
    action: "Allocation_ExecuteTransfer",
    actor: "venue",
    seenBy: ["buyer", "seller", "venue", "cash-registry"],
  });
  assert.deepEqual([step("settled")?.kind, step("settled")?.ending, step("usd-released")?.ending], ["outcome", "success", "other"]);
  assert.deepEqual(
    board.links.filter((link) => link.alternative).map((link) => `${link.from}->${link.to}`),
    ["buyer-locks->usd-released", "seller-locks->bond-released"],
  );
  assert.equal(board.links.length, 7);
});

test("the matrix: a column per step, a step with legs as its root action and each leg, and who acts or sees", () => {
  const workflow = dvpWorkflow();
  assert.deepEqual(
    matrixColumns(workflow).map((column) => [column.id, column.title, column.group, column.step]),
    [
      ["trade", "Trade agreed", null, "trade"],
      ["buyer-locks", "Buyer locks USD", null, "buyer-locks"],
      ["seller-locks", "Seller locks bond", null, "seller-locks"],
      ["settle", "Trade_Settle", "Venue settles", "settle"],
      ["usd-leg", "USD leg", "Venue settles", "settle"],
      ["bond-leg", "Bond leg", "Venue settles", "settle"],
    ],
  );
  assert.equal(matrixCell(workflow, "venue", "trade"), "acts");
  assert.equal(matrixCell(workflow, "buyer", "trade"), "sees");
  assert.equal(matrixCell(workflow, "cash-registry", "trade"), "none");
  // A leg's actor is its step's, unless it names one.
  assert.equal(matrixCell(workflow, "venue", "usd-leg"), "acts");
  assert.equal(matrixCell(workflow, "cash-registry", "usd-leg"), "sees");
  assert.equal(matrixCell(workflow, "cash-registry", "bond-leg"), "none");
});

test("addresses: a workflow by app and id, the step in the details, and the first step by default", () => {
  assert.deepEqual(parseWorkflowPath("/", ""), { app: null, id: null, step: null });
  assert.deepEqual(parseWorkflowPath("/dex/dvp", "?step=settle"), { app: "dex", id: "dvp", step: "settle" });
  assert.equal(workflowPath("dex", "dvp", "settle"), "/dex/dvp?step=settle");
  assert.equal(workflowPath("dex", "dvp"), "/dex/dvp");
  assert.equal(selectedStep(dvpWorkflow(), "settle")?.id, "settle");
  assert.equal(selectedStep(dvpWorkflow(), "nowhere")?.id, "trade");
});

test("transactions: the Ledger's Live view filtered to a workflow, or to a step a transaction is matched to", () => {
  const workflow = dvpWorkflow();
  const step = (id: string) => workflow.steps.find((item) => item.id === id);
  assert.equal(transactionsHref(workflow), "/ledger/live?workflow=dex%2Fdvp");
  assert.equal(transactionsHref(workflow, step("settle")), "/ledger/live?workflow=dex%2Fdvp&step=settle");
  const deadline = workflow.steps.find((item) => item.outcome !== undefined && !(item.reachedBy ?? []).some((reach) => reach.exercise));
  assert.ok(deadline, "the sample has an outcome reached only by a deadline");
  assert.equal(transactionsHref(workflow, deadline), null);
});

test("the picker: a card per workflow, grouped by app in the order given, with its counts and its file's problems", async () => {
  const { pickerGroups } = await import("./view.ts");
  const dvp = dvpWorkflow();
  const other = { ...dvpWorkflow("registry"), id: "transfer", title: "Send DEMO" };
  const groups = pickerGroups([other, dvp, { ...dvp, id: "swap", title: "Swap" }], [{ file: "../dex/workflows/dvp.json" }, { file: "sandtable.json" }]);
  assert.deepEqual(
    groups.map((group) => [group.app, group.cards.map((card) => card.id)]),
    [
      ["registry", ["transfer"]],
      ["dex", ["dvp", "swap"]],
    ],
  );
  const card = groups[1]?.cards[0];
  assert.deepEqual([card?.steps, card?.outcomes, card?.roles.length, card?.problems], [4, 3, 5, 1]);
});

test("a condition in words: the field, where it is read by default, and its values as JSON", async () => {
  const { conditionWords, tokenWorkflows } = await import("./index.ts");
  const burn = tokenWorkflows().find((workflow) => workflow.id === "burn");
  const request = burn?.steps[0];
  assert.ok(request?.where?.[0]);
  assert.deepEqual(conditionWords(request.where[0], request), { field: "transfer.receiver.id", where: "the argument", values: ['"cip-112/burn"'] });
  assert.deepEqual(conditionWords({ field: "tradeId", oneOf: ["a", null] }, { create: { template: "#dex:Dex.Otc:Trade" } }), {
    field: "tradeId",
    where: "the contract",
    values: ['"a"', "null"],
  });
  const { boardOf } = await import("./index.ts");
  assert.equal(boardOf(burn as never).steps[0]?.conditions, 1);
});
