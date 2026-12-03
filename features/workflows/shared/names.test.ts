// A spec's names against the network's packages: what is missing, said with the closest names there are.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { DamlPackage, DamlTemplate, WorkflowDef } from "@sandtable/model";
import { distance, dvpWorkflow, indexPackages, nameProblems, splitDamlRef } from "./index.ts";

function template(name: string, choices: string[]): DamlTemplate {
  return {
    name,
    fields: [],
    signatories: { kind: "unknown" },
    observers: { kind: "unknown" },
    key: null,
    choices: choices.map((choice) => ({ name: choice, consuming: true, argument: { kind: "unit" }, result: { kind: "unit" } })),
    implements: [],
  } as unknown as DamlTemplate;
}

function pkg(name: string, modules: unknown[]): DamlPackage {
  return { packageId: `${name}-id`, name, version: "1.0.0", lfVersion: "2.1", upgrades: null, modules: modules as DamlPackage["modules"], problems: [] };
}

const iface = (name: string, choices: string[]) => ({
  name,
  view: { kind: "unit" },
  choices: choices.map((choice) => ({ name: choice, consuming: false, argument: { kind: "unit" }, result: { kind: "unit" } })),
  requires: [],
});

function packages(): DamlPackage[] {
  return [
    pkg("dex", [{ name: "Dex.Otc", templates: [template("Trade", ["Trade_Settle", "Trade_Cancel"])], interfaces: [], dataTypes: [] }]),
    pkg("splice-api-token-allocation-v1", [
      {
        name: "Splice.Api.Token.AllocationV1",
        templates: [],
        interfaces: [iface("Allocation", ["Allocation_ExecuteTransfer", "Allocation_Cancel", "Allocation_Withdraw"])],
        dataTypes: [],
      },
    ]),
    pkg("splice-api-token-allocation-instruction-v1", [
      {
        name: "Splice.Api.Token.AllocationInstructionV1",
        templates: [],
        interfaces: [iface("AllocationFactory", ["AllocationFactory_Allocate"])],
        dataTypes: [],
      },
    ]),
  ] as unknown as DamlPackage[];
}

test("a spec whose every name is in the packages has no problem", () => {
  assert.deepEqual(nameProblems(dvpWorkflow(), indexPackages(packages())), []);
});

test("a missing package, template, kind, or choice is named with its path and the closest names there are", () => {
  const workflow: WorkflowDef = dvpWorkflow();
  const steps = workflow.steps as unknown as Array<Record<string, unknown>>;
  steps[0] = { ...steps[0], create: { template: "#dex:Dex.Otc:Trades" } };
  steps[1] = {
    ...steps[1],
    exercise: {
      interface: "#splice-api-token-allocation-instruction-v2:Splice.Api.Token.AllocationInstructionV1:AllocationFactory",
      choice: "AllocationFactory_Allocate",
    },
  };
  steps[3] = { ...steps[3], exercise: { template: "#dex:Dex.Otc:Trade", choice: "Trade_Settled" } };
  const legs = (steps[3]?.["inside"] as Array<Record<string, unknown>>) ?? [];
  legs[0] = {
    ...legs[0],
    exercise: { template: "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation", choice: "Allocation_ExecuteTransfer" },
  };
  const found = nameProblems(workflow, indexPackages(packages()));
  const at = (path: string) => found.find((problem) => problem.path === path)?.message ?? "";
  assert.equal(found[0]?.file, "../dex/workflows/dvp.json");
  assert.match(at("steps.0.create.template"), /^dex has no template Dex.Otc:Trades: did you mean Dex.Otc:Trade\?$/);
  assert.match(
    at("steps.1.exercise.interface"),
    /no DAR on the network holds the package splice-api-token-allocation-instruction-v2: did you mean splice-api-token-allocation-instruction-v1/,
  );
  assert.match(at("steps.3.exercise.choice"), /#dex:Dex.Otc:Trade has no choice Trade_Settled; its choices are Trade_Cancel, Trade_Settle$/);
  assert.match(
    at("steps.3.inside.0.exercise.template"),
    /Splice.Api.Token.AllocationV1:Allocation is an interface of splice-api-token-allocation-v1: name it as "interface"/,
  );
  assert.equal(found.length, 4);
});

test("names split, and the edit distance behind the suggestions", () => {
  assert.deepEqual(splitDamlRef("#dex:Dex.Otc:Trade"), { pkg: "dex", entity: "Dex.Otc:Trade" });
  assert.equal(distance("Trade", "Trades"), 1);
  assert.equal(distance("kitten", "sitting"), 3);
  assert.equal(distance("", "abc"), 3);
});
