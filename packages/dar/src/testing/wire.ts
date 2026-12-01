// For tests: a few lines of protobuf encoding and zip writing, so the decoders are checked against
// bytes built field by field, independently of the code under test.

import { crc32, deflateRawSync } from "node:zlib";

export type Bytes = number[] | Uint8Array;

export function concat(...parts: Bytes[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function varint(value: number | bigint): number[] {
  // Negative numbers are their 64-bit two's complement, as protobuf writes int32 and int64.
  let n = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  do {
    const byte = Number(n & 0x7fn);
    n >>= 7n;
    out.push(n === 0n ? byte : byte | 0x80);
  } while (n !== 0n);
  return out;
}

export function zigzag(value: number | bigint): bigint {
  const n = BigInt(value);
  return n >= 0n ? n * 2n : -n * 2n - 1n;
}

const key = (field: number, wireType: number): number[] => varint((field << 3) | wireType);

export const pb = {
  varint: (field: number, value: number | bigint | boolean): Uint8Array => concat(key(field, 0), varint(typeof value === "boolean" ? (value ? 1 : 0) : value)),
  sint: (field: number, value: number | bigint): Uint8Array => concat(key(field, 0), varint(zigzag(value))),
  fixed32: (field: number, write: (view: DataView) => void): Uint8Array => {
    const data = new Uint8Array(4);
    write(new DataView(data.buffer));
    return concat(key(field, 5), data);
  },
  fixed64: (field: number, write: (view: DataView) => void): Uint8Array => {
    const data = new Uint8Array(8);
    write(new DataView(data.buffer));
    return concat(key(field, 1), data);
  },
  bytes: (field: number, ...data: Bytes[]): Uint8Array => {
    const body = concat(...data);
    return concat(key(field, 2), varint(body.length), body);
  },
  string: (field: number, text: string): Uint8Array => pb.bytes(field, new TextEncoder().encode(text)),
  message: (field: number, ...parts: Bytes[]): Uint8Array => pb.bytes(field, ...parts),
  packed: (field: number, values: (number | bigint)[]): Uint8Array => pb.bytes(field, ...values.map((value) => varint(value))),
  raw: (field: number, wireType: number, data: Bytes): Uint8Array => concat(key(field, wireType), data),
};

export interface ZipInput {
  name: string;
  data: Uint8Array;
  // 0 stored, 8 deflated.
  method?: number;
  // Sizes and CRC after the data, in a data descriptor, with zeros in the local header.
  dataDescriptor?: boolean;
  flags?: number;
  // A Unix mode, file type included, as a Unix zip tool records it: 0o100644 for a file, 0o120777
  // for a symbolic link. Without it, the entry says nothing of the system that wrote it.
  unixMode?: number;
}

export function makeZip(inputs: ZipInput[], comment = ""): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const input of inputs) {
    const method = input.method ?? 8;
    const name = new TextEncoder().encode(input.name);
    const body = method === 8 ? new Uint8Array(deflateRawSync(input.data)) : input.data;
    const crc = crc32(input.data) >>> 0;
    const flags = (input.flags ?? 0) | (input.dataDescriptor ? 8 : 0);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, input.dataDescriptor ? 0 : crc, true);
    lv.setUint32(18, input.dataDescriptor ? 0 : body.length, true);
    lv.setUint32(22, input.dataDescriptor ? 0 : input.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const descriptor = new Uint8Array(input.dataDescriptor ? 16 : 0);
    if (input.dataDescriptor) {
      const dv = new DataView(descriptor.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crc, true);
      dv.setUint32(8, body.length, true);
      dv.setUint32(12, input.data.length, true);
    }
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, input.unixMode === undefined ? 20 : (3 << 8) | 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, input.data.length, true);
    cv.setUint16(28, name.length, true);
    if (input.unixMode !== undefined) cv.setUint32(38, (input.unixMode << 16) >>> 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, body, descriptor);
    centrals.push(central);
    offset += local.length + body.length + descriptor.length;
  }
  const directory = concat(...centrals);
  const commentBytes = new TextEncoder().encode(comment);
  const end = new Uint8Array(22 + commentBytes.length);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, inputs.length, true);
  ev.setUint16(10, inputs.length, true);
  ev.setUint32(12, directory.length, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, commentBytes.length, true);
  end.set(commentBytes, 22);
  return concat(...locals, directory, end);
}
