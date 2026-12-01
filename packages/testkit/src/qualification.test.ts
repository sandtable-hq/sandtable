import assert from "node:assert/strict";
import { test } from "node:test";
import { QualificationSchema } from "@sandtable/model";
import { parseQualificationFile, withResult } from "./qualification.ts";

const result = { passed: true, at: "2026-11-30T12:00:00.000Z", tools: { node: "22.18.0" } };

test("a record with results for some capabilities parses", () => {
  const file = parseQualificationFile({ stack: "s", results: { lifecycle: result } });
  assert.deepEqual(file, { stack: "s", results: { lifecycle: result } });
  // The model's schema accepts a partial record too.
  assert.equal(QualificationSchema.safeParse(file).success, true);
});

test("unknown capabilities, fields, and bad entries are refused", () => {
  assert.throws(() => parseQualificationFile({ stack: "s", results: { speed: result } }), /not a capability/);
  assert.throws(() => parseQualificationFile({ stack: "s", results: {}, extra: 1 }), /unknown fields/);
  assert.throws(() => parseQualificationFile({ stack: "", results: {} }), /names its stack/);
  assert.throws(() => parseQualificationFile({ stack: "s", results: { lifecycle: { passed: "yes" } } }), /results\.lifecycle/);
});

test("withResult replaces one capability and keeps the others", () => {
  const file = withResult(parseQualificationFile({ stack: "s", results: { lifecycle: result } }), "recovery", { ...result, passed: false, report: "r.json" });
  assert.deepEqual(Object.keys(file.results), ["lifecycle", "recovery"]);
  assert.equal(file.results.recovery?.passed, false);
});
