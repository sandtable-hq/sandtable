// Matching on the token example's registry: a transfer, a mint, and a burn that share choices, told
// apart by conditions and lineage; legs; and the pass over a participant's updates.

import assert from "node:assert/strict";
import { test } from "node:test";
import { WORKFLOW_API_VERSION, type DamlPackage, type LedgerEvent, type LedgerUpdate, type UpdateHeader, type WorkflowDef } from "@sandtable/model";
import { advancePass, candidateFilter, compileMatcher, emptyMemory, fieldAt, matchableStep, matchUpdate, newPass, type StepRef } from "./index.ts";

const OZ = "openzeppelin-token-cip112-v1";
const TI = "splice-api-token-transfer-instruction-v2";
const RULES = `#${OZ}:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules`;
const FACTORY = `#${TI}:Splice.Api.Token.TransferInstructionV2:TransferFactory`;
const INSTRUCTION = `#${TI}:Splice.Api.Token.TransferInstructionV2:TransferInstruction`;

const outcome = (id: string, kind: "success" | "other", choice?: string, actor = "registry") => ({
  id,
  title: id,
  summary: id,
  outcome: kind,
  ...(choice === undefined ? {} : { reachedBy: [{ actor, exercise: { interface: INSTRUCTION, choice } }] }),
});

function workflow(id: string, first: Record<string, unknown>, second: string, success: string): WorkflowDef {
  return {
    app: "registry",
    source: { kind: "path", path: `registry/workflows/${id}.json` },
    apiVersion: WORKFLOW_API_VERSION,
    id,
    title: id,
    summary: id,
    roles: [
      { id: "registry", title: "Registry" },
      { id: "holder", title: "Holder" },
    ],
    steps: [
      { id: "first", title: "first", summary: "first", actor: "holder", visibleTo: ["holder"], next: [second, "rejected", "withdrawn"], ...first },
      {
        id: second,
        title: second,
        summary: second,
        actor: "holder",
        exercise: { interface: INSTRUCTION, choice: "TransferInstruction_Accept" },
        visibleTo: ["holder"],
        next: [success],
      },
      outcome(success, "success"),
      outcome("rejected", "other", "TransferInstruction_Reject"),
      outcome("withdrawn", "other", "TransferInstruction_Withdraw"),
    ],
  } as WorkflowDef;
}

const transfer = workflow(
  "transfer",
  { exercise: { interface: FACTORY, choice: "TransferFactory_Transfer" }, where: [{ field: "transfer.receiver.id", equals: "" }] },
  "accept",
  "received",
);
const mint = workflow("mint", { exercise: { template: RULES, choice: "TokenRules_OfferMint" } }, "accept", "minted");
const burn = workflow(
  "burn",
  { exercise: { interface: FACTORY, choice: "TransferFactory_Transfer" }, where: [{ field: "transfer.receiver.id", equals: "cip-112/burn" }] },
  "confirm",
  "burned",
);

const nameOf = (id: string) => ({ ozpkg: OZ, tipkg: TI })[id] ?? null;

let offset = 0;
function update(events: LedgerEvent[]): LedgerUpdate {
  offset += 1;
  const header: UpdateHeader = {
    unit: "registry",
    offset,
    updateId: `u${offset}`,
    kind: "transaction",
    synchronizerId: "global::1220",
    recordTime: "2026-12-03T10:00:00Z",
    commandId: null,
    workflowId: null,
    templates: [...new Set(events.map((event) => event.templateId))],
    witnesses: [],
    paidTrafficCost: null,
  };
  return { header, events };
}

const exercised = (
  n: number,
  choice: string,
  contractId: string,
  extra: { interfaceId?: string; argument?: unknown; children?: string[]; templateId?: string } = {},
): LedgerEvent => ({
  kind: "exercised",
  eventId: `e${offset + 1}:${n}`,
  contractId,
  templateId: extra.templateId ?? "ozpkg:OpenZeppelin.Token.Cip112.V1.Transfer:TokenTransferInstruction",
  interfaceId: extra.interfaceId ?? null,
  choice,
  consuming: true,
  actingParties: [],
  witnesses: [],
  argument: extra.argument ?? {},
  result: null,
  children: extra.children ?? [],
});

const created = (n: number, contractId: string): LedgerEvent => ({
  kind: "created",
  eventId: `e${offset + 1}:${n}`,
  contractId,
  templateId: "ozpkg:OpenZeppelin.Token.Cip112.V1.Transfer:TokenTransferInstruction",
  witnesses: [],
  signatories: [],
  observers: [],
  payload: {},
});

const factory = (receiver: string, instruction: string): LedgerEvent[] => [
  exercised(0, "TransferFactory_Transfer", "rules", {
    interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferFactory",
    templateId: "ozpkg:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules",
    argument: { transfer: { receiver: { owner: null, provider: null, id: receiver } } },
    children: [`e${offset + 1}:1`],
  }),
  created(1, instruction),
];

const on = (ref: StepRef) => `${ref.workflow}/${ref.step}${ref.leg === null ? "" : `/${ref.leg}`}`;

test("a mint, a transfer, and a burn on one participant: action, conditions, and lineage place every step", () => {
  offset = 0;
  const matcher = compileMatcher([transfer, mint, burn]);
  const memory = emptyMemory();
  const run = (events: LedgerEvent[]) => {
    const match = matchUpdate(matcher, update(events), nameOf, memory);
    return match.events.map((event) => [event.refs.map(on).join(" | "), event.how]);
  };
  // The registry offers a mint: its own choice, so its action alone places it.
  const offer = run([
    exercised(0, "TokenRules_OfferMint", "rules", { templateId: "ozpkg:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules", children: ["e1:1"] }),
    created(1, "mint-offer"),
  ]);
  assert.deepEqual(offer, [["mint/first", "action"]]);
  // Accepting is the same choice in all three: the offer it consumes was a mint's.
  assert.deepEqual(
    run([exercised(0, "TransferInstruction_Accept", "mint-offer", { interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferInstruction" })]),
    [["mint/accept", "lineage"]],
  );
  // A send and a burn share their choice; the receiver tells them apart.
  assert.deepEqual(run(factory("", "sent")), [["transfer/first", "condition"]]);
  assert.deepEqual(run(factory("cip-112/burn", "burn-request")), [["burn/first", "condition"]]);
  // The registry confirms the burn: lineage again.
  assert.deepEqual(
    run([exercised(0, "TransferInstruction_Accept", "burn-request", { interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferInstruction" })]),
    [["burn/confirm", "lineage"]],
  );
  // A withdraw reaches the transfer's outcome, by lineage.
  assert.deepEqual(
    run([exercised(0, "TransferInstruction_Withdraw", "sent", { interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferInstruction" })]),
    [["transfer/withdrawn", "lineage"]],
  );
  // A reject of a contract Sandtable never saw created stays unplaced: under all three, not guessed.
  assert.deepEqual(
    run([exercised(0, "TransferInstruction_Reject", "unseen", { interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferInstruction" })]),
    [["transfer/rejected | mint/rejected | burn/rejected", "action"]],
  );
  // Something else on the ledger matches nothing.
  assert.deepEqual(run([exercised(0, "Archive", "x", { templateId: "ozpkg:Some.Other:Thing" })]), []);
});

test("a step named by interface needs the interface on the event, and an unknown package matches nothing", () => {
  offset = 0;
  const matcher = compileMatcher([transfer]);
  const sent = factory("", "i1");
  const noInterface = [{ ...(sent[0] as Extract<LedgerEvent, { kind: "exercised" }>), interfaceId: null }, sent[1] as LedgerEvent];
  assert.deepEqual(matchUpdate(matcher, update(noInterface), nameOf, emptyMemory()).events, []);
  assert.deepEqual(matchUpdate(matcher, update(factory("", "i2")), () => null, emptyMemory()).events, []);
});

test("the events a placed step's root caused are matched to its legs", () => {
  offset = 0;
  const leg = (id: string, legId: string) => ({
    id,
    title: id,
    exercise: { interface: INSTRUCTION, choice: "TransferInstruction_Accept" },
    visibleTo: ["registry"],
    where: [{ field: "leg", equals: legId }],
  });
  const settle: WorkflowDef = {
    ...mint,
    id: "settle",
    steps: [
      {
        id: "first",
        title: "first",
        summary: "first",
        actor: "registry",
        exercise: { template: RULES, choice: "TokenRules_OfferMint" },
        visibleTo: ["registry"],
        inside: [leg("cash", "a"), leg("bond", "b")],
        next: ["done"],
      },
      outcome("done", "success"),
    ],
  } as WorkflowDef;
  const ti = { interfaceId: "tipkg:Splice.Api.Token.TransferInstructionV2:TransferInstruction" };
  const match = matchUpdate(
    compileMatcher([settle]),
    update([
      exercised(0, "TokenRules_OfferMint", "rules", { templateId: "ozpkg:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules", children: ["e1:1", "e1:2"] }),
      exercised(1, "TransferInstruction_Accept", "c1", { ...ti, argument: { leg: "b" } }),
      exercised(2, "TransferInstruction_Accept", "c2", { ...ti, argument: { leg: "a" } }),
    ]),
    nameOf,
    emptyMemory(),
  );
  assert.deepEqual(
    match.events.map((event) => [event.eventId, event.refs.map(on).join(" | ")]),
    [
      ["e1:0", "settle/first"],
      ["e1:1", "settle/first/bond"],
      ["e1:2", "settle/first/cash"],
    ],
  );
});

test("the pass reads only candidates, stops where a read fails, and starts there again", async () => {
  offset = 0;
  const matcher = compileMatcher([transfer, mint, burn]);
  const updates = [
    update(factory("", "a")),
    update([exercised(0, "Archive", "x", { templateId: "ozpkg:Some.Other:Thing" })]),
    update(factory("cip-112/burn", "b")),
  ];
  const read: string[] = [];
  let fail = true;
  const input = {
    matcher,
    nameOf,
    candidate: candidateFilter(matcher, [
      {
        name: OZ,
        modules: [
          {
            name: "OpenZeppelin.Token.Cip112.V1.Registry",
            templates: [
              { name: "TokenRules", implements: [{ packageId: "tipkg", module: "Splice.Api.Token.TransferInstructionV2", name: "TransferFactory" }] },
            ],
          },
        ],
      },
    ] as unknown as DamlPackage[]),
    read: async (id: string) => {
      read.push(id);
      if (id === "u3" && fail) throw new Error("the node did not answer");
      return updates.find((item) => item.header.updateId === id) ?? null;
    },
  };
  const pass = await advancePass(
    newPass(),
    updates.map((item) => item.header),
    input,
  );
  assert.deepEqual(read, ["u1", "u3"], "u2 touches no template the workflows name");
  assert.deepEqual(pass.stopped, { offset: 3, reason: "the node did not answer" });
  assert.equal(pass.through, 2);
  fail = false;
  await advancePass(
    pass,
    updates.map((item) => item.header),
    input,
  );
  assert.equal(pass.stopped, null);
  assert.equal(pass.through, 3);
  assert.deepEqual([...pass.matches.keys()], ["u1", "u3"]);
  // Without packages, every transaction is a candidate.
  assert.equal(candidateFilter(matcher, null)(updates[1]?.header as UpdateHeader), true);
});

test("a step is matched when it has an action, an outcome when a transaction reaches it", () => {
  assert.deepEqual(
    transfer.steps.map((step) => [step.id, matchableStep(step)]),
    [
      ["first", true],
      ["accept", true],
      ["received", false],
      ["rejected", true],
      ["withdrawn", true],
    ],
  );
});

test("a field through records", () => {
  assert.equal(fieldAt({ a: { b: { c: "x" } } }, "a.b.c"), "x");
  assert.equal(fieldAt({ a: { b: null } }, "a.b"), null);
  assert.equal(fieldAt({ a: { b: null } }, "a.b.c"), undefined);
  assert.equal(fieldAt({ a: [1] }, "a.0"), undefined);
});
