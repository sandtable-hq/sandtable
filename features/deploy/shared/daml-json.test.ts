// The JSON Ledger API's encoding of Daml values, rule by rule, as daml-json.ts states it with its
// sources, and the round trip between form values and JSON.

import assert from "node:assert/strict";
import test from "node:test";
import type { DamlDataType, DamlType } from "@sandtable/model";
import { formFor, lookupIn, type FormNode } from "./daml-forms.ts";
import {
  dateProblem,
  decodeValue,
  encodeValue,
  initialValue,
  int64Problem,
  numericProblem,
  partyProblem,
  timestampProblem,
  valueFromText,
  type FormValue,
  type JsonValue,
} from "./daml-json.ts";

const PKG = "c".repeat(64);
const name = (entity: string) => ({ packageId: PKG, module: "Main", name: entity });
const con = (entity: string, args: DamlType[] = []): DamlType => ({ kind: "con", name: name(entity), args });
const text = (value: string): FormValue => ({ kind: "text", text: value });
const ALICE = "alice::1220aa";

const dataTypes: Record<string, DamlDataType> = {
  [`${PKG}:Main:Iou`]: {
    kind: "record",
    name: "Iou",
    params: [],
    fields: [
      { name: "owner", type: { kind: "party" } },
      { name: "amount", type: { kind: "numeric", scale: { kind: "nat", value: 10 } } },
      { name: "count", type: { kind: "int64" } },
      { name: "note", type: { kind: "optional", of: { kind: "text" } } },
      { name: "due", type: { kind: "date" } },
      { name: "at", type: { kind: "timestamp" } },
      { name: "active", type: { kind: "bool" } },
      { name: "color", type: con("Color") },
      { name: "how", type: con("How") },
      { name: "observers", type: { kind: "list", of: { kind: "party" } } },
      { name: "meta", type: { kind: "textMap", of: { kind: "text" } } },
      { name: "byParty", type: { kind: "genMap", key: { kind: "party" }, value: { kind: "int64" } } },
      { name: "nested", type: { kind: "optional", of: { kind: "optional", of: { kind: "text" } } } },
      { name: "cid", type: { kind: "contractId", of: con("Iou") } },
      { name: "nothing", type: { kind: "unit" } },
    ],
  },
  [`${PKG}:Main:Color`]: { kind: "enum", name: "Color", constructors: ["Red", "Green"] },
  [`${PKG}:Main:How`]: {
    kind: "variant",
    name: "How",
    params: [],
    constructors: [
      { name: "Cash", type: { kind: "unit" } },
      { name: "Account", type: con("How.Account") },
    ],
  },
  [`${PKG}:Main:How.Account`]: { kind: "record", name: "How.Account", params: [], fields: [{ name: "number", type: { kind: "text" } }] },
};
const iou = formFor(con("Iou"), lookupIn(dataTypes));

function filled(): FormValue {
  return {
    kind: "record",
    fields: {
      owner: text(` ${ALICE} `),
      amount: text("1234.5"),
      count: text("-0042"),
      note: { kind: "optional", value: null },
      due: text("2024-02-29"),
      at: text("2023-04-06T04:30:23.1234569Z"),
      active: { kind: "bool", value: true },
      color: text("Green"),
      how: { kind: "variant", tag: "Account", value: { kind: "record", fields: { number: text("CH-1") } } },
      observers: { kind: "list", items: [text(ALICE)] },
      meta: { kind: "map", entries: [{ key: text("k"), value: text("v") }] },
      byParty: { kind: "map", entries: [{ key: text(ALICE), value: text("7") }] },
      nested: { kind: "optional", value: { kind: "optional", value: null } },
      cid: text("00abc"),
      nothing: { kind: "unit" },
    },
  };
}

const ENCODED: JsonValue = {
  owner: ALICE, // party: a string
  amount: "1234.5", // numeric: a string
  count: "-42", // int64: a string
  note: null, // optional None: null
  due: "2024-02-29",
  at: "2023-04-06T04:30:23.1234569Z",
  active: true,
  color: "Green", // enum: the constructor's name
  how: { tag: "Account", value: { number: "CH-1" } }, // variant: tag and value
  observers: [ALICE], // list: an array
  meta: { k: "v" }, // text map: an object
  byParty: [[ALICE, "7"]], // map: [key, value] pairs
  nested: [], // Optional (Optional Text), Some None: []
  cid: "00abc", // contract id: a string
  nothing: {}, // unit: {}
};

test("every Daml value kind encodes as the JSON Ledger API takes it", () => {
  assert.deepEqual(encodeValue(iou, filled()), { ok: true, json: ENCODED });
});

test("JSON decodes back into the form, which encodes to the same JSON", () => {
  const decoded = decodeValue(iou, ENCODED);
  assert.ok(decoded.ok);
  assert.deepEqual(encodeValue(iou, decoded.value), { ok: true, json: ENCODED });
  // Numbers are accepted for Int and Numeric, and a missing Optional field is None.
  const loose = decodeValue(iou, { ...(ENCODED as Record<string, JsonValue>), count: 5, amount: 1.25, note: undefined });
  assert.ok(loose.ok);
  const fields = loose.value.kind === "record" ? loose.value.fields : {};
  assert.deepEqual(fields["count"], text("5"));
  assert.deepEqual(fields["amount"], text("1.25"));
  assert.deepEqual(fields["note"], { kind: "optional", value: null });
});

test("nested Optionals: None is null, Some None is [], Some (Some x) is [x], and [null] is refused", () => {
  const node: FormNode = {
    kind: "optional",
    type: "Optional (Optional Text)",
    of: { kind: "optional", type: "Optional Text", of: { kind: "text", type: "Text" } },
  };
  const cases: [FormValue, JsonValue][] = [
    [{ kind: "optional", value: null }, null],
    [{ kind: "optional", value: { kind: "optional", value: null } }, []],
    [{ kind: "optional", value: { kind: "optional", value: text("x") } }, ["x"]],
  ];
  for (const [value, json] of cases) {
    assert.deepEqual(encodeValue(node, value), { ok: true, json });
    assert.deepEqual(decodeValue(node, json), { ok: true, value });
  }
  const triple: FormNode = { kind: "optional", type: "", of: node };
  assert.deepEqual(encodeValue(triple, { kind: "optional", value: { kind: "optional", value: { kind: "optional", value: null } } }), { ok: true, json: [[]] });
  assert.equal(decodeValue(node, [null]).ok, false);
  assert.equal(decodeValue(node, ["a", "b"]).ok, false);
});

test("a new form starts empty and reports every required value that is missing, by path", () => {
  const result = encodeValue(iou, initialValue(iou));
  assert.equal(result.ok, false);
  const problems = result.ok ? [] : result.problems.map((problem) => problem.path);
  assert.deepEqual(problems, ["owner", "amount", "count", "due", "at", "cid"]);
});

test("scalar rules: Int range, Numeric scale and precision, dates, UTC times, and party ids", () => {
  assert.equal(int64Problem("9223372036854775807"), null);
  assert.match(int64Problem("9223372036854775808") ?? "", /64-bit/);
  assert.equal(int64Problem("-9223372036854775808"), null);
  assert.match(int64Problem("1.5") ?? "", /whole number/);
  assert.equal(numericProblem("0.0000000001", 10), null);
  assert.match(numericProblem("0.00000000001", 10) ?? "", /at most 10 decimal places/);
  assert.equal(numericProblem("9".repeat(28), 10), null);
  assert.match(numericProblem("9".repeat(29), 10) ?? "", /at most 28 digits/);
  assert.match(numericProblem("1.5", 0) ?? "", /no decimal places/);
  assert.match(numericProblem("1e5", 10) ?? "", /without exponent/);
  assert.equal(dateProblem("2024-02-29"), null);
  assert.match(dateProblem("2023-02-29") ?? "", /calendar/);
  assert.equal(timestampProblem("2023-04-06T04:30:23Z"), null);
  assert.match(timestampProblem("2023-04-06T04:30:23") ?? "", /UTC/, "the UTC designator is required");
  assert.match(timestampProblem("2023-04-06T24:00:00Z") ?? "", /time of day/);
  assert.equal(partyProblem(ALICE), null);
  assert.match(partyProblem("alice") ?? "", /alias is not resolved/);
});

test("duplicate map keys, unknown enum and variant names, extra fields, and bad JSON are problems", () => {
  const value = filled();
  assert.ok(value.kind === "record");
  value.fields["meta"] = {
    kind: "map",
    entries: [
      { key: text("k"), value: text("1") },
      { key: text("k"), value: text("2") },
    ],
  };
  value.fields["color"] = text("Blue");
  value.fields["how"] = { kind: "variant", tag: "Cheque", value: { kind: "unit" } };
  const result = encodeValue(iou, value);
  assert.deepEqual(result.ok ? [] : result.problems.map((problem) => problem.path), ["color", "how", "meta{1}.key"]);
  const extra = decodeValue(iou, { ...(ENCODED as Record<string, JsonValue>), surprise: 1 });
  assert.deepEqual(extra.ok ? [] : extra.problems, [{ path: "surprise", message: "Main:Iou has no field surprise" }]);
  const json: FormNode = { kind: "json", type: "Main:Tree", reason: "recursive" };
  assert.deepEqual(encodeValue(json, { kind: "json", text: '{"a": [1]}' }), { ok: true, json: { a: [1] } });
  assert.equal(encodeValue(json, { kind: "json", text: "{" }).ok, false);
});

test("JSON text fills a form when it fits, and leaves the form empty with the reasons when it does not", () => {
  const fits = valueFromText(iou, JSON.stringify(ENCODED));
  assert.deepEqual(fits.problems, []);
  assert.deepEqual(encodeValue(iou, fits.value), { ok: true, json: ENCODED });
  const broken = valueFromText(iou, "{");
  assert.deepEqual(broken.value, initialValue(iou));
  assert.match(broken.problems[0]?.message ?? "", /not JSON/);
  const wrong = valueFromText(iou, '{"owner": 1}');
  assert.ok(wrong.problems.some((problem) => problem.path === "owner"));
});
