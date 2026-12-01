import assert from "node:assert/strict";
import { test } from "node:test";
import type { DamlDataType, DamlType } from "@sandtable/model";
import type { TemplateTypes } from "./routes.ts";
import { decodeArguments, decodeChoiceValue, describeType, lookupIn, plainNumber, showTyped, showUntyped, valueText, type ShownValue } from "./values.ts";

const PKG = "pkg1";
const name = (n: string) => ({ packageId: PKG, module: "Main", name: n });
const con = (n: string, args: DamlType[] = []): DamlType => ({ kind: "con", name: name(n), args });

const DATA: Record<string, DamlDataType> = {
  [`${PKG}:Main:Pair`]: {
    kind: "record",
    name: "Pair",
    params: ["a", "b"],
    fields: [
      { name: "first", type: { kind: "var", name: "a" } },
      { name: "second", type: { kind: "var", name: "b" } },
    ],
  },
  [`${PKG}:Main:Shape`]: {
    kind: "variant",
    name: "Shape",
    params: [],
    constructors: [
      { name: "Circle", type: { kind: "numeric", scale: { kind: "nat", value: 10 } } },
      { name: "Empty", type: { kind: "unit" } },
    ],
  },
  [`${PKG}:Main:Color`]: { kind: "enum", name: "Color", constructors: ["Red", "Green"] },
  [`${PKG}:Main:Asset`]: {
    kind: "record",
    name: "Asset",
    params: [],
    fields: [
      { name: "owner", type: { kind: "party" } },
      { name: "quantity", type: { kind: "numeric", scale: { kind: "nat", value: 10 } } },
      { name: "since", type: { kind: "date" } },
      { name: "at", type: { kind: "timestamp" } },
      { name: "previous", type: { kind: "optional", of: { kind: "contractId", of: con("Asset") } } },
      { name: "tags", type: { kind: "list", of: { kind: "text" } } },
      { name: "nested", type: { kind: "optional", of: { kind: "optional", of: { kind: "int64" } } } },
      { name: "limits", type: { kind: "textMap", of: { kind: "int64" } } },
      { name: "byColor", type: { kind: "genMap", key: con("Color"), value: { kind: "bool" } } },
      { name: "shape", type: con("Shape") },
      { name: "pair", type: con("Pair", [{ kind: "party" }, { kind: "text" }]) },
    ],
  },
};

const lookup = lookupIn(DATA);

test("numbers are shown plainly, with the exact value kept", () => {
  assert.equal(plainNumber("500.0000000000"), "500");
  assert.equal(plainNumber("41.2000000000"), "41.2");
  assert.equal(plainNumber("-0.0500"), "-0.05");
  assert.equal(plainNumber("12"), "12");
  assert.equal(plainNumber("abc"), "abc");
  assert.deepEqual(showTyped({ kind: "numeric", scale: { kind: "nat", value: 10 } }, "7.5000000000", lookup), {
    kind: "number",
    text: "7.5",
    exact: "7.5000000000",
  });
  assert.deepEqual(showTyped({ kind: "int64" }, 42, lookup), { kind: "number", text: "42", exact: "42" });
});

test("every type the JSON Ledger API encodes is decoded by its type", () => {
  const value = {
    owner: "alice::1220",
    quantity: "100.0000000000",
    since: "2026-11-30",
    at: "2026-11-30T12:00:00.000000Z",
    previous: "00aa",
    tags: ["a", "b"],
    nested: [],
    limits: { daily: "10" },
    byColor: [["Red", true]],
    shape: { tag: "Circle", value: "1.5000000000" },
    pair: { first: "bob::1220", second: "x" },
  };
  const notes: string[] = [];
  const shown = showTyped(con("Asset"), value, lookup, notes);
  assert.deepEqual(notes, []);
  assert.equal(shown.kind, "record");
  const fields = Object.fromEntries((shown as Extract<ShownValue, { kind: "record" }>).fields.map((f) => [f.name, f.value]));
  assert.deepEqual(fields.owner, { kind: "party", id: "alice::1220" });
  assert.deepEqual(fields.quantity, { kind: "number", text: "100", exact: "100.0000000000" });
  assert.deepEqual(fields.since, { kind: "date", iso: "2026-11-30" });
  assert.deepEqual(fields.at, { kind: "time", iso: "2026-11-30T12:00:00.000000Z" });
  assert.deepEqual(fields.previous, { kind: "contract", id: "00aa", templateId: `${PKG}:Main:Asset` });
  assert.deepEqual(fields.tags, {
    kind: "list",
    items: [
      { kind: "text", text: "a" },
      { kind: "text", text: "b" },
    ],
  });
  // Optional (Optional Int): [] is Some None.
  assert.deepEqual(fields.nested, { kind: "some", value: { kind: "none" } });
  assert.deepEqual(fields.limits, { kind: "map", entries: [{ key: { kind: "text", text: "daily" }, value: { kind: "number", text: "10", exact: "10" } }] });
  assert.deepEqual(fields.byColor, {
    kind: "map",
    entries: [{ key: { kind: "enum", type: "Main:Color", constructor: "Red" }, value: { kind: "bool", value: true } }],
  });
  assert.deepEqual(fields.shape, { kind: "variant", type: "Main:Shape", constructor: "Circle", value: { kind: "number", text: "1.5", exact: "1.5000000000" } });
  // A generic record applied to (Party, Text): its type parameters are substituted.
  assert.deepEqual(fields.pair, {
    kind: "record",
    type: "Main:Pair",
    fields: [
      { name: "first", value: { kind: "party", id: "bob::1220" } },
      { name: "second", value: { kind: "text", text: "x" } },
    ],
  });
  assert.deepEqual(showTyped({ kind: "optional", of: { kind: "optional", of: { kind: "int64" } } }, ["3"], lookup), {
    kind: "some",
    value: { kind: "number", text: "3", exact: "3" },
  });
  assert.deepEqual(showTyped({ kind: "optional", of: { kind: "party" } }, null, lookup), { kind: "none" });
});

test("a value that does not match its type is shown as the node returned it, with a note", () => {
  const notes: string[] = [];
  const shown = showTyped(con("Asset"), { owner: 3, quantity: "x", extra: true }, lookup, notes);
  assert.equal(shown.kind, "record");
  const fields = (shown as Extract<ShownValue, { kind: "record" }>).fields;
  assert.equal(fields.find((f) => f.name === "owner")?.value.kind, "json");
  assert.equal(fields.find((f) => f.name === "quantity")?.value.kind, "json");
  // An optional field the node left out is none; a required one is noted.
  assert.deepEqual(fields.find((f) => f.name === "previous")?.value, { kind: "none" });
  assert.equal(fields.find((f) => f.name === "since")?.value.kind, "json");
  assert.equal(fields.find((f) => f.name === "extra")?.value.kind, "json");
  assert.ok(notes.some((note) => /extra is not a field/.test(note)));
  assert.ok(notes.some((note) => /no value for since/.test(note)));
  assert.equal(showTyped(con("Missing"), {}, lookup).kind, "json");
  assert.equal(showTyped({ kind: "var", name: "t" }, 1, lookup).kind, "json");
  assert.equal(showTyped({ kind: "unsupported", reason: "a synonym" }, 1, lookup).kind, "json");
  assert.equal(showTyped(con("Color"), "Blue", lookup).kind, "json");
  assert.equal(showTyped(con("Shape"), { tag: "Square", value: {} }, lookup).kind, "json");
  assert.equal(describeType(con("Pair", [{ kind: "party" }, { kind: "list", of: { kind: "text" } }])), "Main:Pair Party [Text]");
});

test("without types: the JSON as it is, parties Sandtable knows by party, contract ids by their form", () => {
  const isParty = (text: string) => text === "alice::1220";
  const contractId = `00${"ab".repeat(33)}`;
  const shown = showUntyped(
    {
      owner: "alice::1220",
      other: "mallory::1220",
      asset: contractId,
      amount: "250.0000000000",
      when: "2026-11-30T12:00:00Z",
      tags: [],
      empty: {},
      maybe: null,
    },
    isParty,
  );
  assert.equal(shown.kind, "record");
  const fields = Object.fromEntries((shown as Extract<ShownValue, { kind: "record" }>).fields.map((f) => [f.name, f.value]));
  assert.deepEqual(fields.owner, { kind: "party", id: "alice::1220" });
  assert.deepEqual(fields.other, { kind: "text", text: "mallory::1220" });
  assert.deepEqual(fields.asset, { kind: "contract", id: contractId, templateId: null });
  assert.deepEqual(fields.amount, { kind: "number", text: "250", exact: "250.0000000000" });
  assert.deepEqual(fields.when, { kind: "time", iso: "2026-11-30T12:00:00Z" });
  assert.deepEqual(fields.tags, { kind: "list", items: [] });
  assert.deepEqual(fields.empty, { kind: "unit" });
  assert.deepEqual(fields.maybe, { kind: "none" });
  assert.deepEqual(showUntyped({ tag: "Some", value: 1 }), {
    kind: "variant",
    type: null,
    constructor: "Some",
    value: { kind: "number", text: "1", exact: "1" },
  });
});

test("contracts decode with their template's types, or say why not", () => {
  const types: TemplateTypes = {
    status: "read",
    templateId: `${PKG}:Main:Asset`,
    package: { packageId: PKG, name: "demo", version: "1.0.0" },
    source: "./demo.dar",
    module: "Main",
    name: "Asset",
    fields: (DATA[`${PKG}:Main:Asset`] as Extract<DamlDataType, { kind: "record" }>).fields.slice(0, 2),
    signatories: { readable: true, fields: ["owner"] },
    observers: { readable: true, fields: [] },
    key: null,
    choices: [
      {
        name: "Split",
        consuming: true,
        argument: { kind: "numeric", scale: { kind: "nat", value: 10 } },
        result: { kind: "list", of: { kind: "contractId", of: con("Asset") } },
      },
    ],
    dataTypes: DATA,
  };
  const typed = decodeArguments({ owner: "alice::1220", quantity: "1.0000000000" }, types, () => false);
  assert.equal(typed.typed, true);
  assert.equal(
    valueText(typed.value, (id) => (id === "alice::1220" ? "alice" : null)),
    "owner: alice, quantity: 1",
  );
  const result = decodeChoiceValue(["00a", "00b"], types, "Split", "result", () => false);
  assert.deepEqual(result.value, {
    kind: "list",
    items: [
      { kind: "contract", id: "00a", templateId: `${PKG}:Main:Asset` },
      { kind: "contract", id: "00b", templateId: `${PKG}:Main:Asset` },
    ],
  });
  const iface = decodeChoiceValue({}, types, "Lock", "argument", () => false);
  assert.equal(iface.typed, false);
  assert.match(iface.notes[0] ?? "", /no choice Lock/);

  const loading = decodeArguments({ a: 1 }, undefined, () => false);
  assert.equal(loading.typed, false);
  const noDar = decodeArguments({ a: 1 }, { status: "no-dar", templateId: "x:A:B", reason: "No DAR holds it." }, () => false);
  assert.deepEqual(noDar.notes, ["No DAR holds it."]);
  const unknown = decodeArguments({ a: 1 }, { status: "unknown", templateId: "x:A:B", reason: "protos missing" }, () => false);
  assert.match(unknown.notes[0] ?? "", /could not be read: protos missing/);
  // Not a record, though the DAR says it is one.
  assert.equal(decodeArguments("text", types, () => false).typed, false);
});

test("values in one line, for table cells", () => {
  const value: ShownValue = {
    kind: "record",
    type: null,
    fields: [
      { name: "owner", value: { kind: "party", id: "bob::1220abcdef0123456789" } },
      {
        name: "items",
        value: { kind: "list", items: Array.from({ length: 7 }, (_, i): ShownValue => ({ kind: "number", text: String(i), exact: String(i) })) },
      },
      { name: "note", value: { kind: "text", text: "hi" } },
      { name: "shape", value: { kind: "variant", type: null, constructor: "Empty", value: { kind: "unit" } } },
    ],
  };
  assert.equal(
    valueText(value, () => null),
    'owner: bob::1220abcdef01234…, items: [0, 1, 2, 3, 4, and 2 more], note: "hi", shape: Empty',
  );
  assert.equal(valueText({ kind: "text", text: "x".repeat(200) }, () => null, 10).length, 10);
});
