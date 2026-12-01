// The values a generated form holds, and their conversion to and from the JSON Ledger API's encoding
// of Daml values. The encoding, as docs.canton.network states it ("Daml-LF JSON encoding" in the
// Daml-LF reference, and the JavaScript codegen's type table), and as this file writes it:
//
//   Unit                {}
//   Bool                true or false
//   Int                 a string of decimal digits ("42"). Numbers are accepted when read
//   Numeric n, Decimal  a string ("1234.56"), at most n decimal places and 38 digits in all
//   Text                a string
//   Party, ContractId   a string
//   Time                an ISO 8601 UTC string, "2023-04-06T04:30:23.123456Z"
//   Date                "2023-04-06"
//   Record              an object with one property per field
//   Variant             { "tag": constructor, "value": its argument }
//   Enum                the constructor's name as a string
//   List                an array
//   Optional            null for None, the value for Some. Nested: Optional (Optional a) writes
//                       Some None as [] and Some (Some x) as [x]
//   TextMap             an object keyed by the text keys
//   Map (GenMap)        an array of [key, value] pairs. Not stated on docs.canton.network: it is
//                       the HTTP JSON API's encoding, which the Scan API docs say the JSON Ledger
//                       API's is identical to apart from numeric notation and trailing nulls
//
// Every Optional field of a record is written, as null when empty. Pure: no Node or browser imports.

import type { FormNode } from "./daml-forms.ts";

export type FormValue =
  // Text, Party, Int, Numeric, Time, Date, ContractId, and an enum's constructor: as typed.
  | { kind: "text"; text: string }
  | { kind: "bool"; value: boolean }
  | { kind: "unit" }
  | { kind: "record"; fields: Record<string, FormValue> }
  | { kind: "variant"; tag: string; value: FormValue }
  // Null for None.
  | { kind: "optional"; value: FormValue | null }
  | { kind: "list"; items: FormValue[] }
  // TextMap and Map entries. A TextMap's keys are text values.
  | { kind: "map"; entries: { key: FormValue; value: FormValue }[] }
  // JSON text, for a node the form edits as JSON.
  | { kind: "json"; text: string };

export interface ValueProblem {
  // Where in the value: "owner", "transfer.amount", "holders[2]", "meta.values{0}.key".
  path: string;
  message: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type EncodeResult = { ok: true; json: JsonValue } | { ok: false; problems: ValueProblem[] };
export type DecodeResult = { ok: true; value: FormValue } | { ok: false; problems: ValueProblem[] };

// The value a new form starts with: empty text, false, the first constructor, None, no items.
export function initialValue(node: FormNode): FormValue {
  switch (node.kind) {
    case "unit":
      return { kind: "unit" };
    case "bool":
      return { kind: "bool", value: false };
    case "enum":
      return { kind: "text", text: node.constructors[0] ?? "" };
    case "record":
      return { kind: "record", fields: Object.fromEntries(node.fields.map((field) => [field.name, initialValue(field.node)])) };
    case "variant": {
      const [first] = node.constructors;
      return first === undefined
        ? { kind: "variant", tag: "", value: { kind: "unit" } }
        : { kind: "variant", tag: first.name, value: initialValue(first.node) };
    }
    case "optional":
      return { kind: "optional", value: null };
    case "list":
      return { kind: "list", items: [] };
    case "textMap":
    case "genMap":
      return { kind: "map", entries: [] };
    case "json":
      return { kind: "json", text: "" };
    default:
      return { kind: "text", text: "" };
  }
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const NUMERIC_PRECISION = 38;

export function int64Problem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "give a whole number";
  if (!/^-?\d+$/.test(trimmed)) return "a whole number: digits, with an optional minus sign";
  const value = BigInt(trimmed);
  if (value < INT64_MIN || value > INT64_MAX) return "outside the range of a 64-bit integer";
  return null;
}

export function numericProblem(text: string, scale: number): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "give a number";
  const match = /^-?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (match === null) return "a decimal number such as 1234.56, without exponent or grouping";
  const integer = (match[1] ?? "").replace(/^0+(?=\d)/, "");
  const fraction = match[2] ?? "";
  if (fraction.length > scale) return scale === 0 ? "a whole number: this Numeric has no decimal places" : `at most ${scale} decimal places`;
  if (integer !== "0" && integer.length > NUMERIC_PRECISION - scale) return `at most ${NUMERIC_PRECISION - scale} digits before the decimal point`;
  return null;
}

function validDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function dateProblem(text: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (match === null) return "a date as YYYY-MM-DD";
  return validDate(Number(match[1]), Number(match[2]), Number(match[3])) ? null : "not a date in the calendar";
}

export function timestampProblem(text: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/.exec(text.trim());
  if (match === null) return "a UTC time as YYYY-MM-DDThh:mm:ssZ, with optional fractions of a second";
  if (!validDate(Number(match[1]), Number(match[2]), Number(match[3]))) return "not a date in the calendar";
  if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return "not a time of day";
  return null;
}

export function partyProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "give a party id";
  if (!trimmed.includes("::") || /\s/.test(trimmed)) return 'a party id, "<hint>::<namespace>". An alias is not resolved inside arguments';
  return null;
}

export function contractIdProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "give a contract id";
  if (/\s/.test(trimmed)) return "a contract id has no spaces";
  return null;
}

function join(path: string, part: string): string {
  return path === "" ? part : `${path}.${part}`;
}

// ---------------------------------------------------------------------------------------------
// Form value to JSON

export function encodeValue(node: FormNode, value: FormValue, path = ""): EncodeResult {
  const problems: ValueProblem[] = [];
  const json = encode(node, value, path, problems);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, json };
}

function mismatch(path: string, problems: ValueProblem[], node: FormNode): null {
  problems.push({ path, message: `the form holds no ${node.kind} value here` });
  return null;
}

function encode(node: FormNode, value: FormValue, path: string, problems: ValueProblem[]): JsonValue {
  const scalar = (problem: (text: string) => string | null, write: (text: string) => JsonValue): JsonValue => {
    if (value.kind !== "text") return mismatch(path, problems, node);
    const message = problem(value.text);
    if (message !== null) {
      problems.push({ path, message });
      return null;
    }
    return write(value.text.trim());
  };
  switch (node.kind) {
    case "unit":
      return {};
    case "bool":
      return value.kind === "bool" ? value.value : mismatch(path, problems, node);
    case "text":
      return value.kind === "text" ? value.text : mismatch(path, problems, node);
    case "party":
      return scalar(partyProblem, (text) => text);
    case "contractId":
      return scalar(contractIdProblem, (text) => text);
    case "int64":
      return scalar(int64Problem, (text) => BigInt(text).toString());
    case "numeric":
      return scalar(
        (text) => numericProblem(text, node.scale),
        (text) => text,
      );
    case "timestamp":
      return scalar(timestampProblem, (text) => text);
    case "date":
      return scalar(dateProblem, (text) => text);
    case "enum":
      return scalar(
        (text) => (node.constructors.includes(text) ? null : `one of ${node.constructors.join(", ")}`),
        (text) => text,
      );
    case "record": {
      if (value.kind !== "record") return mismatch(path, problems, node);
      const out: { [key: string]: JsonValue } = {};
      for (const field of node.fields) {
        const fieldValue = value.fields[field.name];
        if (fieldValue === undefined) {
          problems.push({ path: join(path, field.name), message: "missing" });
          continue;
        }
        out[field.name] = encode(field.node, fieldValue, join(path, field.name), problems);
      }
      return out;
    }
    case "variant": {
      if (value.kind !== "variant") return mismatch(path, problems, node);
      const constructor = node.constructors.find((candidate) => candidate.name === value.tag);
      if (constructor === undefined) {
        problems.push({ path, message: `choose one of ${node.constructors.map((candidate) => candidate.name).join(", ")}` });
        return null;
      }
      return { tag: constructor.name, value: encode(constructor.node, value.value, join(path, constructor.name), problems) };
    }
    case "optional": {
      if (value.kind !== "optional") return mismatch(path, problems, node);
      if (value.value === null) return null;
      const inner = encode(node.of, value.value, path, problems);
      // Optional (Optional a): Some None is [], Some (Some x) is [x].
      if (node.of.kind === "optional") return inner === null ? [] : [inner];
      return inner;
    }
    case "list":
      if (value.kind !== "list") return mismatch(path, problems, node);
      return value.items.map((item, index) => encode(node.of, item, `${path}[${index}]`, problems));
    case "textMap": {
      if (value.kind !== "map") return mismatch(path, problems, node);
      const out: { [key: string]: JsonValue } = {};
      value.entries.forEach((entry, index) => {
        const key = entry.key.kind === "text" ? entry.key.text : "";
        if (Object.hasOwn(out, key)) problems.push({ path: `${path}{${index}}.key`, message: `the key "${key}" appears twice` });
        out[key] = encode(node.of, entry.value, `${path}{${index}}.value`, problems);
      });
      return out;
    }
    case "genMap": {
      if (value.kind !== "map") return mismatch(path, problems, node);
      const seen = new Set<string>();
      return value.entries.map((entry, index): JsonValue => {
        const key = encode(node.key, entry.key, `${path}{${index}}.key`, problems);
        const text = JSON.stringify(key);
        if (seen.has(text)) problems.push({ path: `${path}{${index}}.key`, message: "this key appears twice" });
        seen.add(text);
        return [key, encode(node.value, entry.value, `${path}{${index}}.value`, problems)];
      });
    }
    case "json": {
      if (value.kind !== "json") return mismatch(path, problems, node);
      if (value.text.trim() === "") {
        problems.push({ path, message: `give the ${node.type} value as JSON` });
        return null;
      }
      try {
        return JSON.parse(value.text) as JsonValue;
      } catch (error) {
        problems.push({ path, message: `not JSON: ${error instanceof Error ? error.message : String(error)}` });
        return null;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// JSON to form value, to fill a form from JSON text or from a contract's arguments

export function decodeValue(node: FormNode, json: unknown, path = ""): DecodeResult {
  const problems: ValueProblem[] = [];
  const value = decode(node, json, path, problems);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

function describe(json: unknown): string {
  if (json === null) return "null";
  if (Array.isArray(json)) return "an array";
  return typeof json === "object" ? "an object" : `a ${typeof json}`;
}

function isObject(json: unknown): json is Record<string, unknown> {
  return typeof json === "object" && json !== null && !Array.isArray(json);
}

function decode(node: FormNode, json: unknown, path: string, problems: ValueProblem[]): FormValue {
  const fail = (message: string): FormValue => {
    problems.push({ path, message });
    return initialValue(node);
  };
  const text = (accept: (json: unknown) => string | null, expected: string): FormValue => {
    const value = accept(json);
    return value === null ? fail(`expected ${expected}, not ${describe(json)}`) : { kind: "text", text: value };
  };
  const stringOnly = (json: unknown): string | null => (typeof json === "string" ? json : null);
  // Int and Numeric are strings in the encoding, and numbers are accepted when read.
  const stringOrNumber = (json: unknown): string | null =>
    typeof json === "string" ? json : typeof json === "number" && Number.isFinite(json) ? String(json) : null;
  switch (node.kind) {
    case "unit":
      return isObject(json) && Object.keys(json).length === 0 ? { kind: "unit" } : fail(`expected {}, not ${describe(json)}`);
    case "bool":
      return typeof json === "boolean" ? { kind: "bool", value: json } : fail(`expected true or false, not ${describe(json)}`);
    case "text":
    case "party":
    case "contractId":
    case "timestamp":
    case "date":
      return text(stringOnly, "a string");
    case "int64":
    case "numeric":
      return text(stringOrNumber, "a number as a string");
    case "enum":
      if (typeof json === "string" && node.constructors.includes(json)) return { kind: "text", text: json };
      return fail(`expected one of ${node.constructors.join(", ")}`);
    case "record": {
      if (!isObject(json)) return fail(`expected an object, not ${describe(json)}`);
      const fields: Record<string, FormValue> = {};
      for (const field of node.fields) {
        const fieldJson = json[field.name];
        // A missing Optional field is None: the JSON Ledger API leaves trailing empty ones out.
        if (fieldJson === undefined && field.node.kind === "optional") fields[field.name] = { kind: "optional", value: null };
        else if (fieldJson === undefined) {
          problems.push({ path: join(path, field.name), message: "missing" });
          fields[field.name] = initialValue(field.node);
        } else fields[field.name] = decode(field.node, fieldJson, join(path, field.name), problems);
      }
      for (const key of Object.keys(json))
        if (!node.fields.some((field) => field.name === key)) problems.push({ path: join(path, key), message: `${node.type} has no field ${key}` });
      return { kind: "record", fields };
    }
    case "variant": {
      if (!isObject(json) || typeof json["tag"] !== "string") return fail(`expected { "tag": …, "value": … }, not ${describe(json)}`);
      const constructor = node.constructors.find((candidate) => candidate.name === json["tag"]);
      if (constructor === undefined) return fail(`${node.type} has no constructor ${json["tag"]}`);
      return { kind: "variant", tag: constructor.name, value: decode(constructor.node, json["value"] ?? {}, join(path, constructor.name), problems) };
    }
    case "optional": {
      if (json === null || json === undefined) return { kind: "optional", value: null };
      if (node.of.kind !== "optional") return { kind: "optional", value: decode(node.of, json, path, problems) };
      // Optional (Optional a): [] is Some None, [x] is Some (Some x).
      if (!Array.isArray(json) || json.length > 1) return fail(`a nested Optional is [] or [value], not ${describe(json)}`);
      if (json.length === 1 && json[0] === null) return fail("a nested Optional is [] or [value], never [null]");
      return { kind: "optional", value: decode(node.of, json.length === 0 ? null : json[0], path, problems) };
    }
    case "list":
      if (!Array.isArray(json)) return fail(`expected an array, not ${describe(json)}`);
      return { kind: "list", items: json.map((item, index) => decode(node.of, item, `${path}[${index}]`, problems)) };
    case "textMap":
      if (!isObject(json)) return fail(`expected an object, not ${describe(json)}`);
      return {
        kind: "map",
        entries: Object.entries(json).map(([key, item], index) => ({
          key: { kind: "text", text: key },
          value: decode(node.of, item, `${path}{${index}}.value`, problems),
        })),
      };
    case "genMap":
      if (!Array.isArray(json)) return fail(`expected an array of [key, value] pairs, not ${describe(json)}`);
      return {
        kind: "map",
        entries: json.map((pair, index) => {
          if (!Array.isArray(pair) || pair.length !== 2) {
            problems.push({ path: `${path}{${index}}`, message: "expected a [key, value] pair" });
            return { key: initialValue(node.key), value: initialValue(node.value) };
          }
          return { key: decode(node.key, pair[0], `${path}{${index}}.key`, problems), value: decode(node.value, pair[1], `${path}{${index}}.value`, problems) };
        }),
      };
    case "json":
      return { kind: "json", text: JSON.stringify(json, null, 2) };
  }
}

// The form value for JSON text: the text's value when it fits the form, the empty form otherwise,
// with the problems that kept it out.
export function valueFromText(node: FormNode, text: string): { value: FormValue; problems: ValueProblem[] } {
  let json: unknown;
  try {
    json = text.trim() === "" ? {} : JSON.parse(text);
  } catch (error) {
    return { value: initialValue(node), problems: [{ path: "", message: `not JSON: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  const decoded = decodeValue(node, json);
  return decoded.ok ? { value: decoded.value, problems: [] } : { value: initialValue(node), problems: decoded.problems };
}
