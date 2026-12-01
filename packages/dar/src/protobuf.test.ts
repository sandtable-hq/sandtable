import assert from "node:assert/strict";
import test from "node:test";
import { ProtoDecodeError, ProtoDecoder, int, message, messages, oneof, str, type FieldDescriptor, type ProtoSchema, type ScalarType } from "./protobuf.ts";
import { concat, pb, varint } from "./testing/wire.ts";

const scalar = (name: string, number: number, type: ScalarType, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  name,
  number,
  type,
  typeName: null,
  repeated: false,
  oneof: null,
  ...extra,
});

const schema: ProtoSchema = {
  messages: new Map([
    [
      "t.All",
      {
        name: "t.All",
        fields: [
          scalar("i32", 1, "int32"),
          scalar("u32", 2, "uint32"),
          scalar("s32", 3, "sint32"),
          scalar("i64", 4, "int64"),
          scalar("u64", 5, "uint64"),
          scalar("s64", 6, "sint64"),
          scalar("b", 7, "bool"),
          scalar("f32", 8, "fixed32"),
          scalar("sf32", 9, "sfixed32"),
          scalar("f64", 10, "fixed64"),
          scalar("sf64", 11, "sfixed64"),
          scalar("fl", 12, "float"),
          scalar("db", 13, "double"),
          scalar("s", 14, "string"),
          scalar("by", 15, "bytes"),
          { name: "color", number: 16, type: "enum", typeName: "t.Color", repeated: false, oneof: null },
          { name: "child", number: 17, type: "message", typeName: "t.Child", repeated: false, oneof: null },
          scalar("nums", 18, "int32", { repeated: true }),
          { name: "children", number: 19, type: "message", typeName: "t.Child", repeated: true, oneof: null },
          scalar("words", 20, "string", { repeated: true }),
          scalar("a", 21, "int32", { oneof: "Sum" }),
          { name: "c", number: 22, type: "message", typeName: "t.Child", repeated: false, oneof: "Sum" },
          { name: "lazy", number: 23, type: "message", typeName: "t.Lazy", repeated: false, oneof: null },
        ],
      },
    ],
    [
      "t.Child",
      {
        name: "t.Child",
        fields: [
          scalar("x", 1, "int32"),
          scalar("y", 2, "string"),
          { name: "next", number: 3, type: "message", typeName: "t.Child", repeated: false, oneof: null },
        ],
      },
    ],
    ["t.Lazy", { name: "t.Lazy", fields: [scalar("x", 1, "int32")] }],
  ]),
  enums: new Map([
    [
      "t.Color",
      {
        name: "t.Color",
        values: new Map([
          [0, "RED"],
          [1, "BLUE"],
        ]),
      },
    ],
  ]),
};

test("varints, zigzag, fixed widths, floats, strings, bytes, and enums decode to their values", () => {
  const bytes = concat(
    pb.varint(1, -5), // int32 written as a 10-byte varint
    pb.varint(2, 0xffffffff),
    pb.sint(3, -3),
    pb.varint(4, -9007199254740993n),
    pb.varint(5, 18446744073709551615n),
    pb.sint(6, -9223372036854775808n),
    pb.varint(7, true),
    pb.fixed32(8, (view) => view.setUint32(0, 4000000000, true)),
    pb.fixed32(9, (view) => view.setInt32(0, -7, true)),
    pb.fixed64(10, (view) => view.setBigUint64(0, 2n ** 63n, true)),
    pb.fixed64(11, (view) => view.setBigInt64(0, -2n, true)),
    pb.fixed32(12, (view) => view.setFloat32(0, 1.5, true)),
    pb.fixed64(13, (view) => view.setFloat64(0, -0.25, true)),
    pb.string(14, "héllo ✓"),
    pb.bytes(15, [1, 2, 3]),
    pb.varint(16, 1),
  );
  const decoded = new ProtoDecoder(schema).decode("t.All", bytes);
  assert.equal(varint(-5).length, 10);
  assert.equal(decoded["i32"], -5);
  assert.equal(decoded["u32"], 4294967295);
  assert.equal(decoded["s32"], -3);
  assert.equal(decoded["i64"], -9007199254740993n);
  assert.equal(decoded["u64"], 18446744073709551615n);
  assert.equal(decoded["s64"], -9223372036854775808n);
  assert.equal(decoded["b"], true);
  assert.equal(decoded["f32"], 4000000000);
  assert.equal(decoded["sf32"], -7);
  assert.equal(decoded["f64"], 2n ** 63n);
  assert.equal(decoded["sf64"], -2n);
  assert.equal(decoded["fl"], 1.5);
  assert.equal(decoded["db"], -0.25);
  assert.equal(decoded["s"], "héllo ✓");
  assert.deepEqual([...(decoded["by"] as Uint8Array)], [1, 2, 3]);
  assert.equal(decoded["color"], 1);
});

test("fields not on the wire are absent, and the readers supply proto3 defaults", () => {
  const decoded = new ProtoDecoder(schema).decode("t.All", new Uint8Array(0));
  assert.deepEqual(decoded, {});
  assert.equal(int(decoded, "i32"), 0);
  assert.equal(str(decoded, "s"), "");
  assert.equal(message(decoded, "child"), null);
  assert.deepEqual(messages(decoded, "children"), []);
  assert.equal(oneof(decoded, "Sum"), null);
});

test("repeated fields decode packed and unpacked, in order, and mixed", () => {
  const bytes = concat(pb.packed(18, [1, 300, -1]), pb.varint(18, 7), pb.string(20, "a"), pb.string(20, "b"));
  const decoded = new ProtoDecoder(schema).decode("t.All", bytes);
  assert.deepEqual(decoded["nums"], [1, 300, -1, 7]);
  assert.deepEqual(decoded["words"], ["a", "b"]);
});

test("nested and repeated messages decode, and a message field seen twice is merged", () => {
  const bytes = concat(
    pb.message(17, pb.varint(1, 1), pb.message(3, pb.string(2, "deep"))),
    pb.message(19, pb.varint(1, 2)),
    pb.message(19, pb.varint(1, 3)),
    pb.message(17, pb.string(2, "merged")),
  );
  const decoded = new ProtoDecoder(schema).decode("t.All", bytes);
  assert.deepEqual(decoded["child"], { x: 1, y: "merged", next: { y: "deep" } });
  assert.deepEqual(decoded["children"], [{ x: 2 }, { x: 3 }]);
});

test("a oneof names its member, and setting another member clears the first", () => {
  const decoder = new ProtoDecoder(schema);
  const zero = decoder.decode("t.All", pb.varint(21, 0));
  assert.equal(oneof(zero, "Sum"), "a");
  assert.equal(zero["a"], 0, "a oneof member set to its default is still set");
  const switched = decoder.decode("t.All", concat(pb.varint(21, 4), pb.message(22, pb.varint(1, 9))));
  assert.equal(oneof(switched, "Sum"), "c");
  assert.equal(switched["a"], undefined);
  assert.deepEqual(switched["c"], { x: 9 });
});

test("unknown fields of every wire type are skipped and reported", () => {
  const unknown: string[] = [];
  const bytes = concat(
    pb.varint(100, 12345678901n),
    pb.fixed64(101, () => undefined),
    pb.bytes(102, [9, 9, 9]),
    pb.fixed32(103, () => undefined),
    pb.varint(1, 42),
  );
  const decoded = new ProtoDecoder(schema).decode("t.All", bytes, (type, number) => unknown.push(`${type}#${number}`));
  assert.deepEqual(decoded, { i32: 42 });
  assert.deepEqual(unknown, ["t.All#100", "t.All#101", "t.All#102", "t.All#103"]);
});

test("a lazy message type is kept as its bytes", () => {
  const inner = pb.varint(1, 5);
  const decoded = new ProtoDecoder(schema, { lazy: new Set(["t.Lazy"]) }).decode("t.All", pb.message(23, inner));
  assert.ok(decoded["lazy"] instanceof Uint8Array);
  assert.deepEqual(new ProtoDecoder(schema).decode("t.Lazy", decoded["lazy"] as Uint8Array), { x: 5 });
});

test("damaged input fails with the path of the field", () => {
  const decoder = new ProtoDecoder(schema);
  const truncated = pb.message(17, pb.message(3, pb.string(2, "deep"))).slice(0, -2);
  assert.throws(
    () => decoder.decode("t.All", truncated),
    (error: unknown) => error instanceof ProtoDecodeError && error.path === "t.All.child" && /truncated/.test(error.message),
  );
  const nested = concat(pb.message(17, pb.message(3, pb.raw(1, 2, [5, 1]))));
  assert.throws(
    () => decoder.decode("t.All", nested),
    (error: unknown) => error instanceof ProtoDecodeError && error.path === "t.All.child.next.x" && /wire type 2/.test(error.message),
  );
  assert.throws(() => decoder.decode("t.All", pb.raw(50, 3, [])), /groups are not supported/);
  assert.throws(
    () => decoder.decode("t.All", new Uint8Array([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])),
    /longer than 10 bytes/,
  );
  assert.throws(() => decoder.decode("t.Nope", new Uint8Array(0)), /no such message type/);
  assert.throws(() => decoder.decode("t.All", pb.string(14, "").slice(0, 1).fill(0)), /field number 0/);
  assert.throws(() => decoder.decode("t.All", pb.bytes(14, [0xff])), /t\.All\.s/, "a string that is not UTF-8");
});

test("nesting deeper than the limit fails instead of exhausting the stack", () => {
  let bytes: Uint8Array = pb.varint(1, 1);
  for (let depth = 0; depth < 20; depth++) bytes = pb.message(3, bytes);
  assert.throws(() => new ProtoDecoder(schema, { maxDepth: 10 }).decode("t.Child", bytes), /nest more than 10 deep/);
  assert.doesNotThrow(() => new ProtoDecoder(schema).decode("t.Child", bytes));
});
