// The workflow steps of a unit's updates, from the specs on disk and the updates in Sandtable's index:
// read on demand, matched from where the last request left off, and stopped, with the reason, where a
// read fails.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { WORKFLOW_API_VERSION, type LedgerEvent, type LedgerUpdate, type ServerContext, type UpdateHeader } from "@sandtable/model";
import { DEFAULT_LIMITS, UnitIndex } from "./store.ts";
import { createWorkflowMatching } from "./workflows.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const TI = "splice-api-token-transfer-instruction-v2";
const INSTRUCTION = `#${TI}:Splice.Api.Token.TransferInstructionV2:TransferInstruction`;

function mint(): unknown {
  return {
    apiVersion: WORKFLOW_API_VERSION,
    id: "mint",
    title: "Mint DEMO",
    summary: "The registry offers a mint, and the holder accepts it.",
    roles: [
      { id: "registry", title: "Registry" },
      { id: "holder", title: "Holder" },
    ],
    steps: [
      {
        id: "offer",
        title: "Registry offers a mint",
        summary: "The offer.",
        actor: "registry",
        exercise: { template: "#oz:Registry:TokenRules", choice: "TokenRules_OfferMint" },
        visibleTo: ["registry", "holder"],
        next: ["accept"],
      },
      {
        id: "accept",
        title: "Holder accepts",
        summary: "The accept.",
        actor: "holder",
        exercise: { interface: INSTRUCTION, choice: "TransferInstruction_Accept" },
        visibleTo: ["holder", "registry"],
        next: ["minted"],
      },
      { id: "minted", title: "Minted", summary: "Done.", outcome: "success" },
    ],
  };
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "st-ledger-workflows-"));
  dirs.push(root);
  await mkdir(join(root, "registry", "workflows"), { recursive: true });
  await writeFile(
    join(root, "sandtable.json"),
    json({
      apiVersion: "sandtable/v2",
      name: "tokens",
      stack: "splice-0.10.3",
      synchronizer: { id: "global" },
      apps: [{ path: "registry/sandtable.app.json" }],
    }),
  );
  await writeFile(
    join(root, "registry", "sandtable.app.json"),
    json({
      apiVersion: "sandtable-app/v1",
      app: "registry",
      synchronizer: "global",
      validators: [{ id: "registry" }],
      workflows: [{ path: "./workflows/mint.json" }],
    }),
  );
  await writeFile(join(root, "registry", "workflows", "mint.json"), json(mint()));
  return root;
}

function header(offset: number, templates: string[]): UpdateHeader {
  return {
    unit: "registry",
    offset,
    updateId: `u${offset}`,
    kind: "transaction",
    synchronizerId: "global::1220",
    recordTime: "2026-12-03T10:00:00Z",
    commandId: null,
    workflowId: null,
    templates,
    witnesses: [],
    paidTrafficCost: null,
  };
}

const exercised = (
  updateId: string,
  choice: string,
  contractId: string,
  templateId: string,
  interfaceId: string | null,
  children: string[] = [],
): LedgerEvent => ({
  kind: "exercised",
  eventId: `${updateId}:0`,
  contractId,
  templateId,
  interfaceId,
  choice,
  consuming: true,
  actingParties: [],
  witnesses: [],
  argument: {},
  result: null,
  children,
});

const RULES = "pkgoz:Registry:TokenRules";
const ORDER = "pkgoz:Transfer:TokenTransferInstruction";

test("a unit's updates get their steps on request, by lineage too, and a later request reads only what is new", async () => {
  const root = await project();
  const ctx = { paths: { specDir: root, stateDir: join(root, ".sandtable", "tokens") } } as unknown as ServerContext;
  const ix = new UnitIndex("registry", "i1", DEFAULT_LIMITS);
  ix.begin(0);
  ix.store([header(1, [RULES, ORDER]), header(2, ["pkgoz:Other:Thing"]), header(3, [ORDER])]);
  const updates: Record<string, LedgerUpdate> = {
    u1: {
      header: header(1, [RULES, ORDER]),
      events: [
        exercised("u1", "TokenRules_OfferMint", "rules", RULES, null, ["u1:1"]),
        { kind: "created", eventId: "u1:1", contractId: "offer", templateId: ORDER, witnesses: [], signatories: [], observers: [], payload: {} },
      ],
    },
    u3: {
      header: header(3, [ORDER]),
      events: [exercised("u3", "TransferInstruction_Accept", "offer", ORDER, "pkgti:Splice.Api.Token.TransferInstructionV2:TransferInstruction")],
    },
    u4: {
      header: header(4, [ORDER]),
      events: [exercised("u4", "TransferInstruction_Accept", "unseen", ORDER, "pkgti:Splice.Api.Token.TransferInstructionV2:TransferInstruction")],
    },
  };
  const read: string[] = [];
  const matching = createWorkflowMatching({
    // The registry's DAR: its rules contract, and its instruction, which implements the interface.
    packages: async () =>
      [
        {
          name: "oz",
          modules: [
            { name: "Registry", templates: [{ name: "TokenRules", implements: [] }] },
            {
              name: "Transfer",
              templates: [
                { name: "TokenTransferInstruction", implements: [{ module: "Splice.Api.Token.TransferInstructionV2", name: "TransferInstruction" }] },
              ],
            },
          ],
        },
      ] as never,
    packageNames: async () =>
      new Map([
        ["pkgoz", "oz"],
        ["pkgti", TI],
      ]),
    read: async (_ctx, _unit, updateId) => {
      read.push(updateId);
      return updates[updateId] ?? null;
    },
  });

  const first = await matching.advance(ctx, [ix]);
  assert.ok(first);
  assert.deepEqual(read, ["u1", "u3"], "u2 touches no template the workflow names");
  assert.deepEqual(
    first.labelsOf("registry", "u1", 1)?.map((label) => [label.title, label.stepTitle, label.how, label.unplaced]),
    [["Mint DEMO", "Registry offers a mint", "action", false]],
  );
  assert.deepEqual(
    first.labelsOf("registry", "u3", 3)?.map((label) => [label.step, label.how]),
    [["accept", "action"]],
  );
  assert.deepEqual(first.labelsOf("registry", "u2", 2), []);
  assert.equal(first.labelsOf("registry", "u4", 4), null, "the index has not reached it");
  // The outcome is reached by no transaction of its own, so the filter does not offer it.
  assert.deepEqual(first.options, [
    {
      app: "registry",
      workflow: "mint",
      title: "Mint DEMO",
      steps: [
        { id: "offer", title: "Registry offers a mint" },
        { id: "accept", title: "Holder accepts" },
      ],
    },
  ]);

  ix.store([header(4, [ORDER])]);
  const second = await matching.advance(ctx, [ix]);
  assert.deepEqual(read, ["u1", "u3", "u4"], "only the new update is read");
  assert.deepEqual(second?.labelsOf("registry", "u4", 4)?.length, 1);
  assert.deepEqual(second?.coverage, [{ unit: "registry", through: 4, stopped: null }]);
});

test("a read that fails stops the unit there, with the reason; without workflow specs there is nothing to match", async () => {
  const root = await project();
  const ctx = { paths: { specDir: root, stateDir: join(root, ".sandtable", "tokens") } } as unknown as ServerContext;
  const ix = new UnitIndex("registry", "i1", DEFAULT_LIMITS);
  ix.begin(0);
  ix.store([header(1, [RULES])]);
  const matching = createWorkflowMatching({
    packages: async () => null,
    packageNames: async () => new Map(),
    read: async () => {
      throw new Error("connection refused");
    },
  });
  const result = await matching.advance(ctx, [ix]);
  assert.deepEqual(result?.coverage, [{ unit: "registry", through: null, stopped: { offset: 1, reason: "connection refused" } }]);
  assert.equal(result?.labelsOf("registry", "u1", 1), null);

  await writeFile(
    join(root, "registry", "sandtable.app.json"),
    json({ apiVersion: "sandtable-app/v1", app: "registry", synchronizer: "global", validators: [{ id: "registry" }] }),
  );
  assert.equal(await matching.advance(ctx, [ix]), null);
});
