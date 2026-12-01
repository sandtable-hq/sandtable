// Readers for wire values. Each checks one field's shape and throws NodeError "protocol", naming
// the field, when the value is not what the API documents. Adapters read every response through
// these, so a changed upstream shape fails loudly instead of producing wrong model values.

import { protocolError } from "./errors.ts";
import type { HttpResponse } from "./transport.ts";

export type WireObject = Readonly<Record<string, unknown>>;

export function parseBody(response: HttpResponse): unknown {
  try {
    return JSON.parse(response.text);
  } catch {
    throw protocolError(response.what, `expected JSON, got ${JSON.stringify(response.text.slice(0, 120))}`);
  }
}

export function object(value: unknown, where: string): WireObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw protocolError(where, "expected an object");
  return value as WireObject;
}

export function string(from: WireObject, key: string, where: string): string {
  const value = from[key];
  if (typeof value !== "string") throw protocolError(where, `expected "${key}" to be a string`);
  return value;
}

// A string that may be absent. An empty string counts as absent: the JSON Ledger API sends ""
// for unset optional strings such as commandId.
export function optionalString(from: WireObject, key: string, where: string): string | null {
  const value = from[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw protocolError(where, `expected "${key}" to be a string`);
  return value;
}

export function boolean(from: WireObject, key: string, where: string, fallback?: boolean): boolean {
  const value = from[key];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") throw protocolError(where, `expected "${key}" to be a boolean`);
  return value;
}

// int64 fields arrive as JSON numbers. A numeric string is accepted too, as some encoders write
// 64-bit integers that way.
export function integer(from: WireObject, key: string, where: string): number {
  const value = optionalInteger(from, key, where);
  if (value === null) throw protocolError(where, `expected "${key}" to be an integer`);
  return value;
}

export function optionalInteger(from: WireObject, key: string, where: string): number | null {
  const value = from[key];
  if (value === undefined || value === null) return null;
  const number = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number)) throw protocolError(where, `expected "${key}" to be an integer`);
  return number;
}

// A list that may be absent, which the JSON Ledger API does for empty lists.
export function list(from: WireObject, key: string, where: string): readonly unknown[] {
  const value = from[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw protocolError(where, `expected "${key}" to be a list`);
  return value;
}

export function strings(from: WireObject, key: string, where: string): string[] {
  return list(from, key, where).map((entry) => {
    if (typeof entry !== "string") throw protocolError(where, `expected "${key}" to hold strings`);
    return entry;
  });
}

// A value of a oneOf type, which the JSON Ledger API encodes as an object with exactly one key
// naming the variant: { "Transaction": { ... } }.
export function variant(value: unknown, where: string): [string, unknown] {
  const entries = Object.entries(object(value, where));
  const first = entries[0];
  if (entries.length !== 1 || first === undefined)
    throw protocolError(where, `expected exactly one variant, got ${entries.map(([key]) => key).join(", ") || "none"}`);
  return first;
}

// The next page token of a paged list. Empty or absent means the last page.
export function nextPageToken(from: WireObject, key: string, where: string): string | null {
  return optionalString(from, key, where);
}

export function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}
