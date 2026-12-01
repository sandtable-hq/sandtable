// A protobuf wire decoder driven by message descriptors. It reads any message whose descriptor it is
// given: varints, zigzag, fixed 32 and 64 bits, floats, length-delimited strings, bytes, and nested
// messages, packed and unpacked repeated fields, enums, and oneofs. It does not encode, and it does
// not read groups, which only proto2 has.
//
// A decoded message is a plain object holding the fields that were on the wire, under their names in
// the .proto file. A field that was not on the wire is absent, so a reader can tell "not set" from
// the default; `field`, `int`, `str`, and the other readers below supply proto3's defaults. Each
// oneof's name holds the name of its member that was set. 64-bit integers are bigints. Messages of a
// type named in `lazy` are not decoded: the field holds their bytes, to decode later or never.

export type ScalarType =
  | "double"
  | "float"
  | "int64"
  | "uint64"
  | "int32"
  | "fixed64"
  | "fixed32"
  | "bool"
  | "string"
  | "bytes"
  | "uint32"
  | "sfixed32"
  | "sfixed64"
  | "sint32"
  | "sint64";

export interface FieldDescriptor {
  name: string;
  number: number;
  type: ScalarType | "message" | "enum";
  // The full name, without a leading dot, of the message or enum type. Null for scalars.
  typeName: string | null;
  repeated: boolean;
  // The oneof this field belongs to.
  oneof: string | null;
}

export interface MessageDescriptor {
  // Full name, such as "daml_lf_2.Type.Con".
  name: string;
  fields: FieldDescriptor[];
}

export interface EnumDescriptor {
  name: string;
  values: ReadonlyMap<number, string>;
}

export interface ProtoSchema {
  messages: ReadonlyMap<string, MessageDescriptor>;
  enums: ReadonlyMap<string, EnumDescriptor>;
}

export type DecodedValue = number | bigint | boolean | string | Uint8Array | DecodedMessage | DecodedValue[];

export interface DecodedMessage {
  [field: string]: DecodedValue | undefined;
}

export interface DecodeOptions {
  // Message types kept as bytes instead of decoded.
  lazy?: ReadonlySet<string>;
  // How deeply messages may nest. Defaults to 500.
  maxDepth?: number;
}

export type UnknownFieldHandler = (typeName: string, fieldNumber: number) => void;

export class ProtoDecodeError extends Error {
  // Where in the message, such as "daml_lf_2.Package.modules[3].templates[0]".
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ProtoDecodeError";
    this.path = path;
  }
}

// Wire types.
const VARINT = 0;
const FIXED64 = 1;
const LENGTH = 2;
const START_GROUP = 3;
const END_GROUP = 4;
const FIXED32 = 5;

const utf8 = new TextDecoder("utf-8", { fatal: true });

// Field types that may be packed: every scalar except strings and bytes, and enums.
function packable(type: FieldDescriptor["type"]): boolean {
  return type !== "string" && type !== "bytes" && type !== "message";
}

function wireTypeOf(type: FieldDescriptor["type"]): number {
  switch (type) {
    case "double":
    case "fixed64":
    case "sfixed64":
      return FIXED64;
    case "float":
    case "fixed32":
    case "sfixed32":
      return FIXED32;
    case "string":
    case "bytes":
    case "message":
      return LENGTH;
    default:
      return VARINT;
  }
}

// Reads one buffer from `pos` to `end`. Every read checks the bounds.
export class WireReader {
  readonly bytes: Uint8Array;
  pos: number;
  readonly end: number;
  private view: DataView | null = null;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  done(): boolean {
    return this.pos >= this.end;
  }

  private byte(): number {
    if (this.pos >= this.end) throw new Error("truncated: the message ends inside a value");
    return this.bytes[this.pos++] as number;
  }

  // A varint's low 32 bits, as a signed number. int32, uint32 (with >>> 0), enum, and bool use it.
  varint32(): number {
    let result = 0;
    for (let shift = 0; ; shift += 7) {
      if (shift >= 70) throw new Error("a varint is longer than 10 bytes");
      const byte = this.byte();
      if (shift < 32) result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
    }
  }

  // A varint as an unsigned 64-bit bigint.
  varint64(): bigint {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (shift >= 70n) throw new Error("a varint is longer than 10 bytes");
      const byte = this.byte();
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return BigInt.asUintN(64, result);
    }
  }

  private dataView(): DataView {
    this.view ??= new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    return this.view;
  }

  private take(size: number): number {
    if (this.end - this.pos < size) throw new Error("truncated: the message ends inside a value");
    const at = this.pos;
    this.pos += size;
    return at;
  }

  fixed32(): number {
    return this.dataView().getUint32(this.take(4), true);
  }

  sfixed32(): number {
    return this.dataView().getInt32(this.take(4), true);
  }

  fixed64(): bigint {
    return this.dataView().getBigUint64(this.take(8), true);
  }

  sfixed64(): bigint {
    return this.dataView().getBigInt64(this.take(8), true);
  }

  float(): number {
    return this.dataView().getFloat32(this.take(4), true);
  }

  double(): number {
    return this.dataView().getFloat64(this.take(8), true);
  }

  // The bounds of a length-delimited value, which the reader moves past.
  delimited(): { start: number; end: number } {
    const length = this.varint32() >>> 0;
    const start = this.take(length);
    return { start, end: start + length };
  }

  skip(wireType: number): void {
    switch (wireType) {
      case VARINT:
        this.varint64();
        return;
      case FIXED64:
        this.take(8);
        return;
      case LENGTH:
        this.delimited();
        return;
      case FIXED32:
        this.take(4);
        return;
      case START_GROUP:
      case END_GROUP:
        throw new Error("groups are not supported: they exist only in proto2");
      default:
        throw new Error(`unknown wire type ${wireType}`);
    }
  }
}

// One scalar or enum value of a field, read with the field's own wire type.
function readScalar(reader: WireReader, type: FieldDescriptor["type"]): DecodedValue {
  switch (type) {
    case "int32":
    case "enum":
      return reader.varint32();
    case "uint32":
      return reader.varint32() >>> 0;
    case "sint32": {
      const n = reader.varint32();
      return (n >>> 1) ^ -(n & 1);
    }
    case "bool":
      return reader.varint64() !== 0n;
    case "int64":
      return BigInt.asIntN(64, reader.varint64());
    case "uint64":
      return reader.varint64();
    case "sint64": {
      const n = reader.varint64();
      return (n >> 1n) ^ -(n & 1n);
    }
    case "fixed32":
      return reader.fixed32();
    case "sfixed32":
      return reader.sfixed32();
    case "fixed64":
      return reader.fixed64();
    case "sfixed64":
      return reader.sfixed64();
    case "float":
      return reader.float();
    case "double":
      return reader.double();
    case "string": {
      const { start, end } = reader.delimited();
      return utf8.decode(reader.bytes.subarray(start, end));
    }
    case "bytes": {
      const { start, end } = reader.delimited();
      return reader.bytes.subarray(start, end);
    }
    case "message":
      throw new Error("a message is not a scalar");
  }
}

interface CompiledMessage {
  descriptor: MessageDescriptor;
  byNumber: Map<number, FieldDescriptor>;
}

export class ProtoDecoder {
  private readonly schema: ProtoSchema;
  private readonly lazy: ReadonlySet<string>;
  private readonly maxDepth: number;
  private readonly compiled = new Map<string, CompiledMessage>();

  constructor(schema: ProtoSchema, options: DecodeOptions = {}) {
    this.schema = schema;
    this.lazy = options.lazy ?? new Set();
    this.maxDepth = options.maxDepth ?? 500;
  }

  private message(typeName: string): CompiledMessage {
    let compiled = this.compiled.get(typeName);
    if (compiled === undefined) {
      const descriptor = this.schema.messages.get(typeName);
      if (descriptor === undefined) throw new ProtoDecodeError(typeName, "the schema has no such message type");
      compiled = { descriptor, byNumber: new Map(descriptor.fields.map((field) => [field.number, field])) };
      this.compiled.set(typeName, compiled);
    }
    return compiled;
  }

  // Decodes a whole buffer as one message of the type. Fields the schema does not define are skipped,
  // and reported to `unknown` with the message type and field number.
  decode(typeName: string, bytes: Uint8Array, unknown?: UnknownFieldHandler): DecodedMessage {
    return this.decodeRange(typeName, new WireReader(bytes), {}, 0, typeName, unknown);
  }

  private decodeRange(
    typeName: string,
    reader: WireReader,
    target: DecodedMessage,
    depth: number,
    path: string,
    unknown: UnknownFieldHandler | undefined,
  ): DecodedMessage {
    if (depth > this.maxDepth) throw new ProtoDecodeError(path, `messages nest more than ${this.maxDepth} deep`);
    const { byNumber } = this.message(typeName);
    while (!reader.done()) {
      let fieldPath = path;
      try {
        const key = reader.varint32() >>> 0;
        const number = key >>> 3;
        const wireType = key & 7;
        if (number === 0) throw new Error("field number 0 is not valid");
        const field = byNumber.get(number);
        if (field === undefined) {
          reader.skip(wireType);
          unknown?.(typeName, number);
          continue;
        }
        fieldPath = `${path}.${field.name}`;
        this.readField(field, wireType, reader, target, depth, fieldPath, unknown);
      } catch (error) {
        if (error instanceof ProtoDecodeError) throw error;
        throw new ProtoDecodeError(fieldPath, error instanceof Error ? error.message : String(error));
      }
    }
    return target;
  }

  private readField(
    field: FieldDescriptor,
    wireType: number,
    reader: WireReader,
    target: DecodedMessage,
    depth: number,
    path: string,
    unknown: UnknownFieldHandler | undefined,
  ): void {
    const expected = wireTypeOf(field.type);
    if (field.repeated) {
      let list = target[field.name] as DecodedValue[] | undefined;
      if (list === undefined) {
        list = [];
        target[field.name] = list;
      }
      if (wireType === LENGTH && packable(field.type)) {
        const { start, end } = reader.delimited();
        const packed = new WireReader(reader.bytes, start, end);
        while (!packed.done()) list.push(readScalar(packed, field.type));
        return;
      }
      if (wireType !== expected) throw new Error(`wire type ${wireType} does not fit a repeated ${field.type} field`);
      list.push(this.readOne(field, reader, undefined, depth, `${path}[${list.length}]`, unknown));
      return;
    }
    if (wireType !== expected) throw new Error(`wire type ${wireType} does not fit a ${field.type} field`);
    if (field.oneof !== null) {
      // Setting one member of a oneof clears the others.
      const previous = target[field.oneof];
      if (typeof previous === "string" && previous !== field.name) delete target[previous];
      target[field.oneof] = field.name;
    }
    // A message field that appears twice is merged, as protobuf parsers do.
    const existing = target[field.name];
    const into = field.type === "message" && isMessage(existing) ? existing : undefined;
    target[field.name] = this.readOne(field, reader, into, depth, path, unknown);
  }

  private readOne(
    field: FieldDescriptor,
    reader: WireReader,
    into: DecodedMessage | undefined,
    depth: number,
    path: string,
    unknown: UnknownFieldHandler | undefined,
  ): DecodedValue {
    if (field.type !== "message") return readScalar(reader, field.type);
    const typeName = field.typeName;
    if (typeName === null) throw new Error("a message field without a type name");
    const { start, end } = reader.delimited();
    if (this.lazy.has(typeName)) return reader.bytes.subarray(start, end);
    return this.decodeRange(typeName, new WireReader(reader.bytes, start, end), into ?? {}, depth + 1, path, unknown);
  }
}

function isMessage(value: DecodedValue | undefined): value is DecodedMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

// ---------------------------------------------------------------------------------------------
// Readers for decoded messages, with proto3's defaults for fields that were not on the wire. Each
// throws when a present value has the wrong shape, which only a wrong schema can cause.

export function message(from: DecodedMessage, name: string): DecodedMessage | null {
  const value = from[name];
  if (value === undefined) return null;
  if (!isMessage(value)) throw new Error(`${name} is not a message`);
  return value;
}

export function messages(from: DecodedMessage, name: string): DecodedMessage[] {
  const value = from[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isMessage)) throw new Error(`${name} is not a list of messages`);
  return value as DecodedMessage[];
}

export function int(from: DecodedMessage, name: string): number {
  const value = from[name];
  if (value === undefined) return 0;
  if (typeof value !== "number") throw new Error(`${name} is not a 32-bit number`);
  return value;
}

export function ints(from: DecodedMessage, name: string): number[] {
  const value = from[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "number")) throw new Error(`${name} is not a list of numbers`);
  return value as number[];
}

export function bigint(from: DecodedMessage, name: string): bigint {
  const value = from[name];
  if (value === undefined) return 0n;
  if (typeof value !== "bigint") throw new Error(`${name} is not a 64-bit number`);
  return value;
}

export function bool(from: DecodedMessage, name: string): boolean {
  const value = from[name];
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error(`${name} is not a bool`);
  return value;
}

export function str(from: DecodedMessage, name: string): string {
  const value = from[name];
  if (value === undefined) return "";
  if (typeof value !== "string") throw new Error(`${name} is not a string`);
  return value;
}

export function strs(from: DecodedMessage, name: string): string[] {
  const value = from[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(`${name} is not a list of strings`);
  return value as string[];
}

export function bytes(from: DecodedMessage, name: string): Uint8Array {
  const value = from[name];
  if (value === undefined) return new Uint8Array(0);
  if (!(value instanceof Uint8Array)) throw new Error(`${name} is not bytes`);
  return value;
}

// The member of a oneof that was set, or null.
export function oneof(from: DecodedMessage, name: string): string | null {
  const value = from[name];
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error(`oneof ${name} does not name its member`);
  return value;
}

export function has(from: DecodedMessage, name: string): boolean {
  return from[name] !== undefined;
}
