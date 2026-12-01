import assert from "node:assert/strict";
import test from "node:test";
import { resolveName, schemaFromFileDescriptors } from "./descriptors.ts";
import { loadDamlLfSchema, SchemaError } from "./schema.ts";
import { protoFixtureDir } from "./testing/fixtures.ts";
import { concat, pb } from "./testing/wire.ts";

// FieldDescriptorProto, encoded field by field: name 1, number 3, label 4, type 5, type_name 6,
// oneof_index 9, proto3_optional 17.
function field(name: string, number: number, type: number, extra: { label?: number; typeName?: string; oneof?: number; optional?: boolean } = {}): Uint8Array {
  return concat(
    pb.string(1, name),
    pb.varint(3, number),
    pb.varint(4, extra.label ?? 1),
    pb.varint(5, type),
    extra.typeName === undefined ? [] : pb.string(6, extra.typeName),
    extra.oneof === undefined ? [] : pb.varint(9, extra.oneof),
    extra.optional ? pb.varint(17, true) : [],
  );
}

test("FileDescriptorProtos become a schema: nested types, oneofs, repeated fields, enums, and relative names", () => {
  const file = concat(
    pb.string(1, "demo.proto"),
    pb.string(2, "demo"),
    pb.message(
      4, // message_type
      pb.string(1, "Outer"),
      pb.message(2, field("inner", 1, 11, { typeName: "Inner" })),
      pb.message(2, field("items", 2, 11, { typeName: "Outer.Inner", label: 3 })),
      pb.message(2, field("pick_a", 3, 5, { oneof: 0 })),
      pb.message(2, field("pick_b", 4, 9, { oneof: 0 })),
      pb.message(2, field("maybe", 5, 5, { oneof: 1, optional: true })),
      pb.message(2, field("color", 6, 14, { typeName: ".demo.Color" })),
      pb.message(2, field("other", 7, 11, { typeName: "Other" })),
      pb.message(3, pb.string(1, "Inner"), pb.message(2, field("x", 1, 17))),
      pb.message(8, pb.string(1, "Sum")),
      pb.message(8, pb.string(1, "_maybe")),
    ),
    pb.message(4, pb.string(1, "Other")),
    pb.message(5, pb.string(1, "Color"), pb.message(2, pb.string(1, "RED"), pb.varint(2, 0)), pb.message(2, pb.string(1, "BLUE"), pb.varint(2, 1))),
  );
  const schema = schemaFromFileDescriptors([file]);
  const outer = schema.messages.get("demo.Outer");
  assert.ok(outer);
  const byName = new Map(outer.fields.map((f) => [f.name, f]));
  assert.equal(byName.get("inner")?.typeName, "demo.Outer.Inner", "resolved in the innermost scope first");
  assert.equal(byName.get("items")?.typeName, "demo.Outer.Inner");
  assert.equal(byName.get("items")?.repeated, true);
  assert.equal(byName.get("pick_a")?.oneof, "Sum");
  assert.equal(byName.get("pick_b")?.oneof, "Sum");
  assert.equal(byName.get("maybe")?.oneof, null, "a proto3 optional field is a plain field");
  assert.equal(byName.get("color")?.typeName, "demo.Color");
  assert.equal(byName.get("color")?.type, "enum");
  assert.equal(byName.get("other")?.typeName, "demo.Other");
  assert.equal(schema.messages.get("demo.Outer.Inner")?.fields[0]?.type, "sint32");
  assert.deepEqual(
    [...(schema.enums.get("demo.Color")?.values ?? [])],
    [
      [0, "RED"],
      [1, "BLUE"],
    ],
  );
});

test("a reference no loaded file defines, or a group field, is refused", () => {
  const dangling = concat(pb.string(2, "demo"), pb.message(4, pb.string(1, "A"), pb.message(2, field("b", 1, 11, { typeName: "Missing" }))));
  assert.throws(() => schemaFromFileDescriptors([dangling]), /refers to Missing/);
  const group = concat(pb.string(2, "demo"), pb.message(4, pb.string(1, "A"), pb.message(2, field("g", 1, 10, { typeName: "A" }))));
  assert.throws(() => schemaFromFileDescriptors([group]), /group/);
});

test("names resolve from the innermost scope outwards, and a leading dot is already full", () => {
  const known = new Set(["a.b.C", "a.C", "a.b.C.D", "C"]);
  const exists = (name: string): boolean => known.has(name);
  assert.equal(resolveName("C", "a.b.X", exists), "a.b.C");
  assert.equal(resolveName("C", "a.X", exists), "a.C");
  assert.equal(resolveName("C.D", "a.b.X", exists), "a.b.C.D");
  assert.equal(resolveName(".C", "a.b.X", exists), "C");
  assert.equal(resolveName("Z", "a.b.X", exists), null);
});

test("the pinned Daml-LF protos load into a schema with the archive and Daml-LF 2 messages", async () => {
  const schema = await loadDamlLfSchema(await protoFixtureDir());
  const payload = schema.messages.get("daml_lf.ArchivePayload");
  assert.deepEqual(
    payload?.fields.map((f) => [f.name, f.number, f.type, f.oneof]),
    [
      ["minor", 3, "string", null],
      ["patch", 5, "int32", null],
      ["daml_lf_1", 2, "bytes", "Sum"],
      ["daml_lf_2", 4, "bytes", "Sum"],
    ],
  );
  const type = schema.messages.get("daml_lf_2.Type");
  assert.equal(type?.fields.find((f) => f.name === "con")?.typeName, "daml_lf_2.Type.Con");
  assert.equal(type?.fields.find((f) => f.name === "interned_type")?.oneof, "Sum");
  assert.equal(type?.fields.find((f) => f.name === "nat")?.type, "sint64");
  const varArgs = schema.messages.get("daml_lf_2.Type.Var")?.fields.find((f) => f.name === "args");
  assert.equal(varArgs?.typeName, "daml_lf_2.Type", "a nested message's reference to its parent resolves");
  assert.equal(schema.enums.get("daml_lf_2.BuiltinType")?.values.get(19), "TEXTMAP");
});

test("a folder without the archive protos is refused with a SchemaError", async () => {
  await assert.rejects(loadDamlLfSchema(import.meta.dirname), SchemaError);
  await assert.rejects(loadDamlLfSchema("/nonexistent/protos"), SchemaError);
});
