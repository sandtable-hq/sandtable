// Readers for decoded Admin API messages, in the shape protos.ts asks the proto loader for. Like
// wire.ts, each checks one field and throws NodeError "protocol", naming the field, when the value
// is not what the protos define, so a changed upstream shape fails loudly.

import { createHash } from "node:crypto";
import { protocolError } from "../errors.ts";
import { integer, object, type WireObject } from "../wire.ts";

export { boolean, integer, list, object, optionalString, string, strings, type WireObject } from "../wire.ts";

// A message field. Null when it is unset.
export function message(from: WireObject, key: string, where: string): WireObject | null {
  const value = from[key];
  if (value === undefined || value === null) return null;
  return object(value, `${where}: ${key}`);
}

export function requiredMessage(from: WireObject, key: string, where: string): WireObject {
  const value = message(from, key, where);
  if (value === null) throw protocolError(where, `expected "${key}" to be set`);
  return value;
}

// Which member of a oneof is set: the loader names it in the oneof's own property. Null when none is.
export function oneof(from: WireObject, name: string, where: string): string | null {
  const value = from[name];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw protocolError(where, `expected oneof "${name}" to name its member`);
  return value;
}

// An enum value by name, such as "TOPOLOGY_CHANGE_OP_ADD_REPLACE".
export function enumName(from: WireObject, key: string, where: string): string {
  const value = from[key];
  if (typeof value !== "string") throw protocolError(where, `expected "${key}" to be an enum name`);
  return value;
}

export function enumNames(from: WireObject, key: string, where: string): string[] {
  const value = from[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) throw protocolError(where, `expected "${key}" to hold enum names`);
  return value as string[];
}

// Maps an enum name to our word by stripping its prefix: "PARTICIPANT_PERMISSION_SUBMISSION" with
// prefix "PARTICIPANT_PERMISSION_" is "submission". UNSPECIFIED, or a name without the prefix, is a
// protocol error: the node sent a value the protos say it never sends.
export function enumWord(name: string, prefix: string, where: string): string {
  if (!name.startsWith(prefix) || name === `${prefix}UNSPECIFIED`) throw protocolError(where, `unexpected ${prefix}* value ${name}`);
  return name.slice(prefix.length).toLowerCase().replaceAll("_", "-");
}

export function bytes(from: WireObject, key: string, where: string): Uint8Array {
  const value = from[key];
  if (!(value instanceof Uint8Array)) throw protocolError(where, `expected "${key}" to be bytes`);
  return value;
}

export function hex(value: Uint8Array): string {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex");
}

export function sha256Hex(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

// RFC 3339 in UTC with microseconds, the precision Canton keeps: 2026-11-30T12:00:00.123456Z. The
// same width for every time, so the strings sort as the times do.
export function microsToIso(micros: number): string {
  const millis = Math.floor(micros / 1000);
  const rest = micros - millis * 1000;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime())) throw new RangeError(`${micros} microseconds is not a time`);
  return `${date.toISOString().slice(0, 23)}${String(rest).padStart(3, "0")}Z`;
}

// A google.protobuf.Timestamp field: { seconds, nanos }. Null when it is unset.
export function timestamp(from: WireObject, key: string, where: string): string | null {
  const value = message(from, key, where);
  if (value === null) return null;
  const seconds = integer(value, "seconds", `${where}: ${key}`);
  const nanos = integer(value, "nanos", `${where}: ${key}`);
  try {
    return microsToIso(seconds * 1_000_000 + Math.floor(nanos / 1000));
  } catch {
    throw protocolError(where, `"${key}" is not a time`);
  }
}

export function requiredTimestamp(from: WireObject, key: string, where: string): string {
  const value = timestamp(from, key, where);
  if (value === null) throw protocolError(where, `expected "${key}" to be set`);
  return value;
}

// The other way, for requests: a google.protobuf.Timestamp from an RFC 3339 UTC time with up to
// nanoseconds, exactly, as a time read from a node comes back.
export function timestampToWire(iso: string): { seconds: string; nanos: number } {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  const millis = match === null ? Number.NaN : new Date(`${match[1]}Z`).getTime();
  if (match === null || Number.isNaN(millis)) throw new RangeError(`not an RFC 3339 time in UTC: ${iso}`);
  return { seconds: String(millis / 1000), nanos: Number((match[2] ?? "").padEnd(9, "0")) };
}

// A google.protobuf.Duration field in whole seconds. Null when it is unset.
export function durationSeconds(from: WireObject, key: string, where: string): number | null {
  const value = message(from, key, where);
  return value === null ? null : integer(value, "seconds", `${where}: ${key}`);
}
