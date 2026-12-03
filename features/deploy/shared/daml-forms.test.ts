// Form descriptions from DAR types: built by hand for generic, recursive, and missing types, and
// from the two committed DARs of the stack's images through packages/dar.

import assert from "node:assert/strict";
import test from "node:test";
import { createDarReader, classifyDar } from "@sandtable/dar";
import { darFixture, LIFECYCLE_DAR, protoFixtureDir, TRANSFER_INSTRUCTION_DAR } from "@sandtable/dar/testing";
import type { DamlDataType, DamlType, DarContents } from "@sandtable/model";
import { countFields, formFor, hasJsonFields, lookupIn, substitute, typeText, type FormNode } from "./daml-forms.ts";
import { encodeValue, initialValue } from "./daml-json.ts";
import { argumentsForm, choiceLabel, commandTargets, findTarget, signatoriesText, typesView, type DamlTypesView } from "./dar-types.ts";

const PKG = "d".repeat(64);
const con = (entity: string, args: DamlType[] = []): DamlType => ({ kind: "con", name: { packageId: PKG, module: "Main", name: entity }, args });

const generic: Record<string, DamlDataType> = {
  // data Pair a n = Pair with first : a; amount : Numeric n
  [`${PKG}:Main:Pair`]: {
    kind: "record",
    name: "Pair",
    params: ["a", "n"],
    fields: [
      { name: "first", type: { kind: "var", name: "a" } },
      { name: "amount", type: { kind: "numeric", scale: { kind: "var", name: "n" } } },
    ],
  },
  // data Tree = Tree with label : Text; children : [Tree]
  [`${PKG}:Main:Tree`]: {
    kind: "record",
    name: "Tree",
    params: [],
    fields: [
      { name: "label", type: { kind: "text" } },
      { name: "children", type: { kind: "list", of: con("Tree") } },
    ],
  },
};

test("type parameters are substituted where a generic record is applied, the scale of a Numeric included", () => {
  const node = formFor(con("Pair", [{ kind: "party" }, { kind: "nat", value: 4 }]), lookupIn(generic));
  assert.deepEqual(node, {
    kind: "record",
    type: "Main:Pair Party 4",
    fields: [
      { name: "first", required: true, node: { kind: "party", type: "Party" } },
      { name: "amount", required: true, node: { kind: "numeric", type: "Numeric 4", scale: 4 } },
    ],
  });
  assert.deepEqual(substitute({ kind: "list", of: { kind: "var", name: "a" } }, new Map([["a", { kind: "text" }]])), { kind: "list", of: { kind: "text" } });
});

test("a record that contains itself stops at a JSON field; a missing definition or an unapplied variable is JSON too", () => {
  const tree = formFor(con("Tree"), lookupIn(generic));
  assert.equal(tree.kind, "record");
  const children = tree.kind === "record" ? tree.fields[1]?.node : undefined;
  assert.deepEqual(children, {
    kind: "list",
    type: "[Main:Tree]",
    of: { kind: "json", type: "Main:Tree", reason: "Main:Tree contains itself, so its form would not end" },
  });
  assert.equal(hasJsonFields(tree), true);
  assert.deepEqual(formFor(con("Missing"), lookupIn(generic)), { kind: "json", type: "Main:Missing", reason: "the DAR holds no definition of Main:Missing" });
  assert.equal(formFor({ kind: "var", name: "a" }, lookupIn(generic)).kind, "json");
  assert.equal(formFor(con("Pair", [{ kind: "text" }]), lookupIn(generic)).kind, "json", "a wrong number of type arguments");
});

test("types read as they are written in Daml", () => {
  assert.equal(typeText({ kind: "numeric", scale: { kind: "nat", value: 10 } }), "Decimal");
  assert.equal(typeText({ kind: "optional", of: { kind: "contractId", of: con("Tree") } }), "Optional (ContractId Main:Tree)");
  assert.equal(typeText({ kind: "genMap", key: { kind: "party" }, value: { kind: "list", of: { kind: "text" } } }), "Map Party [Text]");
  assert.equal(typeText(con("Pair", [{ kind: "int64" }, { kind: "nat", value: 2 }])), "Main:Pair Int 2");
});

async function read(fileName: string): Promise<DarContents> {
  return (await createDarReader(await protoFixtureDir())).read(await darFixture(fileName));
}

function view(contents: DarContents, packageId = contents.mainPackageId ?? ""): DamlTypesView {
  const built = typesView(contents, packageId, { sha256: "0".repeat(64), fileName: "test.dar", origin: "store" }, classifyDar(contents));
  assert.ok(built);
  return built;
}

function node(result: { node: FormNode } | { reason: string }): FormNode {
  assert.ok("node" in result, "reason" in result ? result.reason : "");
  return result.node;
}

test("splice-validator-lifecycle: create and exercise forms for its templates", async () => {
  const types = view(await read(LIFECYCLE_DAR));
  assert.equal(types.package.name, "splice-validator-lifecycle");
  const creatable = commandTargets(types, "create");
  assert.deepEqual(
    creatable.map((target) => target.id),
    ["#splice-validator-lifecycle:Splice.ValidatorOnboarding:UsedSecret", "#splice-validator-lifecycle:Splice.ValidatorOnboarding:ValidatorOnboarding"],
  );
  const onboarding = findTarget(creatable, "#splice-validator-lifecycle:Splice.ValidatorOnboarding:ValidatorOnboarding");
  assert.ok(onboarding);
  assert.deepEqual(onboarding.signatories, { readable: true, fields: ["sv"] });
  assert.equal(signatoriesText(onboarding), "Signatories come from the field sv. Act as that party");
  assert.deepEqual(onboarding.choices.map(choiceLabel), ["Archive", "ValidatorOnboarding_Match", "ValidatorOnboarding_Expire"]);
  // The ledger reports created contracts by package id: that finds the same target.
  assert.equal(findTarget(creatable, `${types.package.packageId}:Splice.ValidatorOnboarding:ValidatorOnboarding`), onboarding);

  const create = node(argumentsForm(types, onboarding, "create", ""));
  assert.deepEqual(create, {
    kind: "record",
    type: "Splice.ValidatorOnboarding:ValidatorOnboarding",
    fields: [
      { name: "sv", required: true, node: { kind: "party", type: "Party" } },
      { name: "candidateSecret", required: true, node: { kind: "text", type: "Text" } },
      { name: "expiresAt", required: true, node: { kind: "timestamp", type: "Time" } },
    ],
  });
  const value = initialValue(create);
  assert.ok(value.kind === "record");
  value.fields["sv"] = { kind: "text", text: "sv::1220ab" };
  value.fields["candidateSecret"] = { kind: "text", text: "s3cret" };
  value.fields["expiresAt"] = { kind: "text", text: "2030-01-01T00:00:00Z" };
  assert.deepEqual(encodeValue(create, value), { ok: true, json: { sv: "sv::1220ab", candidateSecret: "s3cret", expiresAt: "2030-01-01T00:00:00Z" } });

  const match = node(argumentsForm(types, onboarding, "exercise", "ValidatorOnboarding_Match"));
  assert.deepEqual(match.kind === "record" ? match.fields.map((field) => [field.name, field.node.kind]) : [], [
    ["providedSecret", "text"],
    ["validator", "party"],
  ]);
  // Archive's argument is DA.Internal.Template:Archive, an empty record from a dependency.
  assert.deepEqual(node(argumentsForm(types, onboarding, "exercise", "Archive")), { kind: "record", type: "DA.Internal.Template:Archive", fields: [] });
  assert.deepEqual(argumentsForm(types, onboarding, "exercise", "Nope"), { reason: "Splice.ValidatorOnboarding:ValidatorOnboarding has no choice Nope" });
});

test("splice-api-token-transfer-instruction: interface choices with records from dependencies, variants, maps, and decimals", async () => {
  const contents = await read(TRANSFER_INSTRUCTION_DAR);
  const types = view(contents);
  assert.deepEqual(commandTargets(types, "create"), [], "an interface package has nothing to create");
  const targets = commandTargets(types, "exercise");
  assert.deepEqual(
    targets.map((target) => [target.kind, target.id]),
    [
      ["interface", "#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferFactory"],
      ["interface", "#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferInstruction"],
    ],
  );
  const factory = targets[0];
  assert.ok(factory);
  assert.equal(signatoriesText(factory), null, "an interface has no signatories of its own");
  assert.deepEqual(factory.choices.map(choiceLabel), ["Archive", "TransferFactory_Transfer (nonconsuming)", "TransferFactory_PublicFetch (nonconsuming)"]);
  const transfer = node(argumentsForm(types, factory, "exercise", "TransferFactory_Transfer"));
  const fields = transfer.kind === "record" ? Object.fromEntries(transfer.fields.map((field) => [field.name, field.node])) : {};
  // ExtraArgs holds a ChoiceContext, a TextMap of AnyValue, a variant that contains itself: its
  // values are edited as JSON, one level down.
  const extraArgs = fields["extraArgs"];
  const context = extraArgs?.kind === "record" ? extraArgs.fields.find((field) => field.name === "context")?.node : undefined;
  const values = context?.kind === "record" ? context.fields[0]?.node : undefined;
  const anyValue = values?.kind === "textMap" ? values.of : undefined;
  assert.equal(anyValue?.kind, "variant");
  assert.ok(anyValue?.kind === "variant");
  const list = anyValue.constructors.find((constructor) => constructor.name === "AV_List")?.node;
  assert.deepEqual(list?.kind === "list" ? list.of : undefined, {
    kind: "json",
    type: "Splice.Api.Token.MetadataV1:AnyValue",
    reason: "Splice.Api.Token.MetadataV1:AnyValue contains itself, so its form would not end",
  });
  assert.equal(hasJsonFields(fields["transfer"] as FormNode), false, "the transfer itself has a form for every field");
  const inner = fields["transfer"];
  assert.equal(inner?.kind, "record");
  const transferFields = inner?.kind === "record" ? Object.fromEntries(inner.fields.map((field) => [field.name, field.node])) : {};
  assert.deepEqual(transferFields["amount"], { kind: "numeric", type: "Decimal", scale: 10 });
  assert.deepEqual(transferFields["inputHoldingCids"], {
    kind: "list",
    type: "[ContractId Splice.Api.Token.HoldingV1:Holding]",
    of: { kind: "contractId", type: "Splice.Api.Token.HoldingV1:Holding" },
  });
  assert.deepEqual(transferFields["meta"], {
    kind: "record",
    type: "Splice.Api.Token.MetadataV1:Metadata",
    fields: [{ name: "values", required: true, node: { kind: "textMap", type: "TextMap Text", of: { kind: "text", type: "Text" } } }],
  });
  assert.ok(countFields(transfer) >= 10);

  // The view's status is a variant whose second constructor takes a record with a Map.
  const statusKey = Object.keys(types.dataTypes).find((key) => key.endsWith(":TransferInstructionStatus"));
  assert.ok(statusKey);
  const status = formFor(
    {
      kind: "con",
      name: { packageId: types.package.packageId, module: "Splice.Api.Token.TransferInstructionV1", name: "TransferInstructionStatus" },
      args: [],
    },
    lookupIn(types.dataTypes),
  );
  assert.deepEqual(status.kind === "variant" ? status.constructors.map((constructor) => [constructor.name, constructor.node.kind]) : [], [
    ["TransferPendingReceiverAcceptance", "unit"],
    ["TransferPendingInternalWorkflow", "record"],
  ]);
  const workflow = status.kind === "variant" ? status.constructors[1]?.node : undefined;
  assert.deepEqual(workflow?.kind === "record" ? workflow.fields[0]?.node : undefined, {
    kind: "genMap",
    type: "Map Party Text",
    key: { kind: "party", type: "Party" },
    value: { kind: "text", type: "Text" },
  });

  // Only reachable data types are sent: nothing from daml-stdlib that the choices do not use.
  assert.ok(Object.keys(types.dataTypes).length < 40);
  assert.equal(typesView(contents, "e".repeat(64), types.source, types.outcome), null);
});
