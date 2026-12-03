// Workflow specs of milestone W: one file's shape and rules, the app spec's list of them, and the
// rules across files. The delivery versus payment below is written as an agent would write it.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APP_API_VERSION,
  NETWORK_API_VERSION,
  parseNetworkFile,
  resolveNetwork,
  type AppFileInput,
  type FileProblem,
  type NetworkFileInput,
  type ResolvedNetwork,
} from "./spec-v2.ts";
import { parseWorkflowFile, resolveWorkflows, stepKind, WORKFLOW_API_VERSION, workflowFileName, type WorkflowFileInput } from "./workflow.ts";

const ALLOCATION = "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation";
const FACTORY = "#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory";
const TRADE = "#dex:Dex.Otc:Trade";

function dvp(): WorkflowFileInput {
  return {
    apiVersion: WORKFLOW_API_VERSION,
    id: "dvp",
    title: "Delivery versus payment",
    summary: "The venue settles a trade against two registries: the buyer's USD for the seller's bond, both or neither.",
    roles: [
      { id: "buyer", title: "Buyer" },
      { id: "seller", title: "Seller" },
      { id: "venue", title: "Venue", party: "dex-operator" },
      { id: "cash-registry", title: "Cash registry" },
      { id: "bond-registry", title: "Bond registry" },
    ],
    runs: {
      keys: [
        { template: TRADE, field: "tradeId" },
        { interface: ALLOCATION, field: "allocation.settlement.settlementRef.id" },
      ],
    },
    steps: [
      {
        id: "trade",
        title: "Trade agreed",
        summary: "The venue records the trade both sides agreed to, and asks each side to allocate its leg.",
        actor: "venue",
        create: { template: TRADE },
        visibleTo: ["buyer", "seller", "venue"],
        next: ["buyer-locks", "seller-locks"],
      },
      {
        id: "buyer-locks",
        title: "Buyer locks USD",
        summary: "The buyer allocates USD to the payment leg, and the cash registry locks the holdings.",
        actor: "buyer",
        exercise: { interface: FACTORY, choice: "AllocationFactory_Allocate" },
        disclosed: [{ contract: "AllocationFactory", from: "cash-registry" }],
        visibleTo: ["buyer", "venue", "cash-registry"],
        next: ["settle", "usd-released"],
      },
      {
        id: "seller-locks",
        title: "Seller locks bond",
        summary: "The seller allocates the bond to the delivery leg, and the bond registry locks it.",
        actor: "seller",
        exercise: { interface: FACTORY, choice: "AllocationFactory_Allocate" },
        disclosed: [{ contract: "AllocationFactory", from: "bond-registry" }],
        visibleTo: ["seller", "venue", "bond-registry"],
        next: ["settle", "bond-released"],
      },
      {
        id: "settle",
        title: "Venue settles",
        summary: "The venue settles both legs in one transaction. Each registry sees only its own leg.",
        actor: "venue",
        exercise: { template: TRADE, choice: "Trade_Settle" },
        visibleTo: ["buyer", "seller", "venue"],
        inside: [
          {
            id: "usd-leg",
            title: "USD leg",
            exercise: { interface: ALLOCATION, choice: "Allocation_ExecuteTransfer" },
            visibleTo: ["buyer", "seller", "venue", "cash-registry"],
            disclosed: [{ contract: "Execute-transfer context", from: "cash-registry" }],
          },
          {
            id: "bond-leg",
            title: "Bond leg",
            exercise: { interface: ALLOCATION, choice: "Allocation_ExecuteTransfer" },
            visibleTo: ["buyer", "seller", "venue", "bond-registry"],
            disclosed: [{ contract: "Execute-transfer context", from: "bond-registry" }],
          },
        ],
        next: ["settled"],
      },
      { id: "settled", title: "Settled", summary: "Each side holds the other's asset.", outcome: "success" },
      {
        id: "usd-released",
        title: "USD released",
        summary: "The buyer withdrew the USD, or all three cancelled the allocation.",
        outcome: "other",
        reachedBy: [
          { actor: "buyer", exercise: { interface: ALLOCATION, choice: "Allocation_Withdraw" } },
          { actor: "venue", exercise: { interface: ALLOCATION, choice: "Allocation_Cancel" } },
        ],
      },
      {
        id: "bond-released",
        title: "Bond released",
        summary: "The seller withdrew the bond, or the settlement deadline passed.",
        outcome: "other",
        reachedBy: [{ actor: "seller", exercise: { interface: ALLOCATION, choice: "Allocation_Withdraw" } }, { deadline: "settleBefore passes" }],
      },
    ],
  };
}

const FILE = "../dex/workflows/dvp.json";

function problems(input: unknown): FileProblem[] {
  const result = parseWorkflowFile(input, FILE);
  assert.ok(!result.ok, "expected problems");
  return result.problems;
}

const has = (found: FileProblem[], path: string, message: RegExp): void => {
  assert.ok(
    found.some((problem) => problem.file === FILE && problem.path === path && message.test(problem.message)),
    `no problem at ${path} matching ${message}:\n${JSON.stringify(found, null, 2)}`,
  );
};

/** The DvP with one step changed. */
function withStep(id: string, change: (step: Record<string, unknown>) => void): WorkflowFileInput {
  const workflow = dvp();
  const step = workflow.steps.find((item) => item.id === id) as unknown as Record<string, unknown>;
  change(step);
  return workflow;
}

test("a delivery versus payment written in full parses, and each step says what it does", () => {
  const result = parseWorkflowFile(dvp(), FILE);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(
    result.value.steps.map((step) => [step.id, stepKind(step)]),
    [
      ["trade", "create"],
      ["buyer-locks", "exercise"],
      ["seller-locks", "exercise"],
      ["settle", "exercise"],
      ["settled", "outcome"],
      ["usd-released", "outcome"],
      ["bond-released", "outcome"],
    ],
  );
});

test("names are written in full: a template by package name, a choice, a field path, and ids", () => {
  const found = problems(
    withStep("trade", (step) => {
      step["create"] = { template: "Dex.Otc:Trade" };
      step["id"] = "Trade";
    }),
  );
  has(found, "steps.0.create.template", /#<package-name>:<Module>:<Entity>/);
  has(found, "steps.0.id", /lowercase letters, digits, or hyphens/);
  const key = dvp();
  key.runs = { keys: [{ template: TRADE, field: "trade id" }] };
  has(problems(key), "runs.keys.0.field", /record fields joined by dots/);
});

test("text is cut to what fits on the board, and unknown fields are refused", () => {
  const found = problems(
    withStep("trade", (step) => {
      step["title"] = "The venue records the agreed trade";
      step["colour"] = "green";
    }),
  );
  has(found, "steps.0.title", /at most 24 characters/);
  has(found, "steps.0", /colour/);
});

test("references: roles, steps, and legs are declared, and ids are used once across steps and legs", () => {
  const workflow = withStep("buyer-locks", (step) => {
    step["actor"] = "purchaser";
    step["visibleTo"] = ["buyer", "auditor"];
    step["next"] = ["settle", "settle", "buyer-locks", "nowhere"];
  });
  workflow.roles.push({ id: "buyer", title: "Buyer again" });
  const leg = workflow.steps[3]?.inside?.[0];
  assert.ok(leg);
  leg.id = "trade";
  const found = problems(workflow);
  has(found, "roles.5.id", /role "buyer" is declared twice/);
  has(found, "steps.1.actor", /no role has the id "purchaser"/);
  has(found, "steps.1.visibleTo.1", /no role has the id "auditor"/);
  has(found, "steps.1.next.1", /"settle" is named twice/);
  has(found, "steps.1.next.2", /does not lead to itself/);
  has(found, "steps.1.next.3", /no step has the id "nowhere"/);
  has(found, "steps.3.inside.0.id", /"trade" is already the id of steps.0/);
});

test("a step acts, does one thing, says who sees it, and leads somewhere; an outcome only ends", () => {
  const step = problems(
    withStep("trade", (item) => {
      delete item["actor"];
      delete item["visibleTo"];
      delete item["next"];
      item["exercise"] = { template: TRADE, interface: ALLOCATION, choice: "Trade_Settle" };
      item["reachedBy"] = [{ deadline: "never" }];
    }),
  );
  has(step, "steps.0.actor", /names the role that acts/);
  has(step, "steps.0", /creates a contract or exercises a choice, and only one/);
  has(step, "steps.0.visibleTo", /which roles are expected to see it/);
  has(step, "steps.0.next", /leads somewhere/);
  has(step, "steps.0.exercise", /the template or the interface .* only one/);
  has(step, "steps.0.reachedBy", /only an outcome has reachedBy/);

  const outcome = problems(
    withStep("settled", (item) => {
      item["actor"] = "venue";
      item["next"] = ["trade"];
    }),
  );
  has(outcome, "steps.4.actor", /an outcome ends a run: it has no actor/);
  has(outcome, "steps.4.next", /it has no next/);

  const reach = problems(
    withStep("bond-released", (item) => {
      item["reachedBy"] = [{ actor: "seller", deadline: "soon" }, { actor: "seller" }, {}];
    }),
  );
  has(reach, "steps.6.reachedBy.0", /an actor and an exercise, or by a deadline, and only one/);
  has(reach, "steps.6.reachedBy.1", /has an actor and an exercise/);
  has(reach, "steps.6.reachedBy.2", /an actor and an exercise, or by a deadline/);
});

test("the flow starts somewhere, reaches every step, and every step can still end in an outcome", () => {
  const unreached = dvp();
  unreached.steps.push({ id: "audit", title: "Audit", summary: "An auditor looks.", outcome: "other" });
  has(problems(unreached), "steps.7", /no run reaches "audit" from a first step/);

  // A loop with no way out never ends.
  const stuck = withStep("settle", (step) => {
    step["next"] = ["renegotiate"];
  });
  stuck.steps.push({
    id: "renegotiate",
    title: "Renegotiate",
    summary: "The venue proposes new terms.",
    actor: "venue",
    create: { template: TRADE },
    visibleTo: ["venue"],
    next: ["settle"],
  });
  has(problems(stuck), "steps.3.next", /no outcome can be reached from "settle"/);

  // The same loop with a way out is fine: a counter-offer may go round any number of times.
  const loop = withStep("settle", (step) => {
    step["next"] = ["renegotiate", "settled"];
  });
  loop.steps.push({ ...(stuck.steps[7] as object), next: ["settle"] } as WorkflowFileInput["steps"][number]);
  assert.ok(parseWorkflowFile(loop, FILE).ok);

  const ends = dvp();
  ends.steps = ends.steps
    .filter((step) => step.outcome === undefined)
    .map((step) => ({ ...step, next: (step.next ?? []).filter((id) => !id.includes("release") && id !== "settled") }));
  (ends.steps[3] as { next: string[] }).next = ["trade"];
  const found = problems(ends);
  has(found, "steps", /at least one outcome/);
  has(found, "steps", /every step has a step before it/);
});

test("a run key names a template or an interface", () => {
  const workflow = dvp();
  workflow.runs = { keys: [{ template: TRADE, interface: ALLOCATION, field: "tradeId" }, { field: "tradeId" }] };
  const found = problems(workflow);
  has(found, "runs.keys.0", /the template or the interface whose field it reads/);
  has(found, "runs.keys.1", /the template or the interface whose field it reads/);
});

// ---------------------------------------------------------------------------------------------
// Across files

const SHA = "a".repeat(64);

function networkInput(): NetworkFileInput {
  return {
    apiVersion: NETWORK_API_VERSION,
    name: "markets",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [
      { path: "../dex/sandtable.app.json" },
      { path: "../cash/sandtable.app.json" },
      { path: "../bonds/sandtable.app.json" },
      { url: "https://example.com/fx/sandtable.app.json", sha256: SHA },
    ],
    validators: [{ id: "wallet" }],
    seed: { parties: [{ alias: "alice", on: "wallet" }], users: [], dars: [] },
  };
}

function app(id: string, fields: Partial<AppFileInput> = {}): AppFileInput {
  return {
    apiVersion: APP_API_VERSION,
    app: id,
    synchronizer: "global",
    validators: [{ id }],
    seed: { parties: [{ alias: id === "dex" ? "dex-operator" : `${id}-admin`, on: id }], users: [], dars: [] },
    ...fields,
  };
}

function apps(dexFields: Partial<AppFileInput> = {}, fxFields: Partial<AppFileInput> = {}) {
  const net = parseNetworkFile(networkInput());
  assert.ok(net.ok);
  return resolveNetwork(net.value, [
    { input: app("dex", { workflows: [{ path: "./workflows/dvp.json" }, { path: "workflows/swap.json" }], ...dexFields }) },
    { input: app("cash-registry") },
    { input: app("bond-registry") },
    { input: app("fx", fxFields) },
  ]);
}

function network(): ResolvedNetwork {
  const result = apps();
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

test("an app spec lists its workflow specs, and the resolved network names them by path from sandtable.json", () => {
  assert.deepEqual(network().workflows, [
    { app: "dex", source: { kind: "path", path: "../dex/workflows/dvp.json" } },
    { app: "dex", source: { kind: "path", path: "../dex/workflows/swap.json" } },
  ]);
  const twice = apps({ workflows: [{ path: "./workflows/dvp.json" }, { path: "workflows/dvp.json" }] });
  assert.ok(!twice.ok);
  assert.ok(twice.problems.some((p) => p.file === "../dex/sandtable.app.json" && p.path === "workflows.1" && /listed as workflows.0 too/.test(p.message)));
  const byUrl = apps({}, { workflows: [{ path: "./flows/fx.json" }] });
  assert.ok(!byUrl.ok);
  assert.ok(byUrl.problems.some((p) => p.path === "workflows.0.path" && /names its workflow specs by URL/.test(p.message)));
  const absolute = apps({ workflows: [{ path: "/Users/me/dvp.json" }] });
  assert.ok(!absolute.ok);
  assert.ok(absolute.problems.some((p) => p.path === "workflows.0.path" && /relative to the app spec/.test(p.message)));
});

test("across files: one id per workflow in an app, disclosed contracts served by apps of the network, and pinned parties it seeds", () => {
  const net = network();
  const swap: WorkflowFileInput = { ...dvp(), id: "dvp", title: "Swap" };
  const resolved = resolveWorkflows(net, [{ input: dvp() }, { input: swap }]);
  assert.ok(!resolved.ok);
  assert.ok(
    resolved.problems.some(
      (p) => p.file === "../dex/workflows/swap.json" && p.path === "id" && /already has a workflow "dvp", in \.\.\/dex\/workflows\/dvp\.json/.test(p.message),
    ),
  );

  const elsewhere = dvp();
  elsewhere.id = "swap";
  (elsewhere.roles[2] as { party: string }).party = "venue-operator";
  const disclosed = elsewhere.steps[3]?.inside?.[1]?.disclosed?.[0];
  assert.ok(disclosed);
  disclosed.from = "bonds";
  const found = resolveWorkflows(net, [{ input: dvp() }, { input: elsewhere }]);
  assert.ok(!found.ok);
  assert.ok(found.problems.some((p) => p.path === "roles.2.party" && /no party with the alias "venue-operator"/.test(p.message)));
  assert.ok(
    found.problems.some(
      (p) => p.path === "steps.3.inside.1.disclosed.0.from" && /no app "bonds"; its apps are dex, cash-registry, bond-registry, fx/.test(p.message),
    ),
  );

  const ok = resolveWorkflows(net, [{ input: dvp() }, { input: { ...dvp(), id: "swap", title: "Swap" } }]);
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(
    ok.value.map((workflow) => [workflow.app, workflow.id, workflowFileName(workflow.source)]),
    [
      ["dex", "dvp", "../dex/workflows/dvp.json"],
      ["dex", "swap", "../dex/workflows/swap.json"],
    ],
  );
});

test("a workflow file the loader could not read stops the resolve without a problem of its own, and the count must match", () => {
  const net = network();
  const result = resolveWorkflows(net, [{ input: dvp() }, null]);
  assert.deepEqual(result, { ok: false, problems: [] });
  assert.throws(() => resolveWorkflows(net, [{ input: dvp() }]), /one entry per workflow file: 2, given 1/);
  // A shape problem names the file and the path in it.
  const bad = resolveWorkflows(net, [{ input: { apiVersion: WORKFLOW_API_VERSION } }, { input: dvp() }]);
  assert.ok(!bad.ok && bad.problems.some((p) => p.file === "../dex/workflows/dvp.json" && p.path === "id"));
});

// ---------------------------------------------------------------------------------------------
// Conditions (proposed for W2)

test("conditions tell apart steps that take the same action: a field of the argument or the contract, one value or several", () => {
  const workflow = withStep("buyer-locks", (step) => {
    step["where"] = [
      { field: "allocation.transferLeg.receiver", equals: null },
      { field: "allocation.transferLegId", oneOf: ["payment", "cash"] },
      { field: "expectedAdmin", in: "contract", equals: "usd-admin" },
    ];
  });
  const legs = workflow.steps[3]?.inside ?? [];
  (legs[0] as Record<string, unknown>)["where"] = [{ field: "transfer.amount", equals: "10.0000000000" }];
  const parsed = parseWorkflowFile(workflow, FILE);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  assert.deepEqual(parsed.value.steps[1]?.where?.[0], { field: "allocation.transferLeg.receiver", equals: null });
});

test("a condition has one of equals and oneOf, a create reads no argument, and an outcome has no conditions", () => {
  const found = problems(
    withStep("trade", (step) => {
      step["where"] = [{ field: "tradeId", equals: "t-1", oneOf: ["t-2"] }, { field: "tradeId" }, { field: "tradeId", in: "argument", equals: "t-1" }];
    }),
  );
  has(found, "steps.0.where.0", /in equals, or the values in oneOf, and only one/);
  has(found, "steps.0.where.1", /in equals, or the values in oneOf, and only one/);
  has(found, "steps.0.where.2.in", /a create has no choice argument/);
  const shape = problems(
    withStep("trade", (step) => {
      step["where"] = [{ field: "trade id", equals: 1 }];
    }),
  );
  has(shape, "steps.0.where.0.field", /record fields joined by dots/);
  const outcome = problems(
    withStep("settled", (step) => {
      step["where"] = [{ field: "tradeId", equals: "t-1" }];
    }),
  );
  has(outcome, "steps.4.where", /an outcome ends a run: it has no where/);
  const empty = problems(
    withStep("buyer-locks", (step) => {
      step["where"] = [];
    }),
  );
  assert.ok(empty.some((problem) => problem.path === "steps.1.where"));
});
