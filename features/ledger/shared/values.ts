// Daml values as the JSON Ledger API returns them, made readable. Pure.
//
// With the DAR's types (TemplateTypes), each value is decoded by its type: a Party is a party, a
// ContractId links to its contract, a Numeric is a number, a record has its fields in the order the
// template declares them. Without types, the JSON is shown as it is, and only what the value itself
// shows is drawn: a string that is the id of a party Sandtable knows is drawn as that party, and one
// with the form of a contract id as a contract id. The screen says which of the two it is.
//
// The encoding follows the JSON Ledger API's (the deploy feature's README has the table): Int64 and
// Numeric as strings, records as objects, variants as { tag, value }, enums as their constructor's
// name, Optional as null or the value, and Optional (Optional a) as [] or [x].

import type { DamlChoice, DamlDataType, DamlField, DamlType } from "@sandtable/model";
import type { TemplateTypesResponse } from "./routes.ts";
import { typeKey } from "./templates.ts";

export interface ShownField {
  name: string;
  value: ShownValue;
}

export type ShownValue =
  | { kind: "unit" }
  | { kind: "bool"; value: boolean }
  // Int64 or Numeric: `text` is plain, without trailing zeros; `exact` as the node wrote it.
  | { kind: "number"; text: string; exact: string }
  | { kind: "text"; text: string }
  | { kind: "party"; id: string }
  // The template the type names, "<package id>:<module>:<entity>", when it names one.
  | { kind: "contract"; id: string; templateId: string | null }
  | { kind: "time"; iso: string }
  | { kind: "date"; iso: string }
  // `type` is "<module>:<name>" when the type is known.
  | { kind: "record"; type: string | null; fields: ShownField[] }
  | { kind: "variant"; type: string | null; constructor: string; value: ShownValue }
  | { kind: "enum"; type: string | null; constructor: string }
  | { kind: "list"; items: ShownValue[] }
  | { kind: "none" }
  // Only for a nested optional, where "some none" and "none" differ.
  | { kind: "some"; value: ShownValue }
  | { kind: "map"; entries: { key: ShownValue; value: ShownValue }[] }
  // Shown as the JSON the node returned, with why.
  | { kind: "json"; value: unknown; note: string };

export interface Decoded {
  value: ShownValue;
  // "typed": decoded with the DAR's types. "untyped": the JSON as the node returned it.
  typed: boolean;
  // Why it is untyped, or where the value did not match its type.
  notes: string[];
}

// A contract id's form: hex, starting with the version byte 00, with a 32-byte discriminator.
const CONTRACT_ID = /^00[0-9a-f]{64,}$/;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const ISO_DATE = /^\d{4}-\d\d-\d\d$/;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const MAX_DEPTH = 40;

// "500.0000000000" -> "500", "41.2000000000" -> "41.2". Anything else as it is.
export function plainNumber(text: string): string {
  const match = /^(-?\d+)(?:\.(\d*?)0*)?$/.exec(text.trim());
  if (!match) return text;
  const whole = match[1] as string;
  const fraction = match[2] ?? "";
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

// ---------------------------------------------------------------------------------------------
// Without types

export function showUntyped(json: unknown, isParty: (text: string) => boolean = () => false, depth = 0): ShownValue {
  if (depth > MAX_DEPTH) return { kind: "json", value: json, note: "Nested too deep to show field by field." };
  if (json === null || json === undefined) return { kind: "none" };
  if (typeof json === "boolean") return { kind: "bool", value: json };
  if (typeof json === "number") return { kind: "number", text: plainNumber(String(json)), exact: String(json) };
  if (typeof json === "string") {
    if (isParty(json)) return { kind: "party", id: json };
    if (CONTRACT_ID.test(json)) return { kind: "contract", id: json, templateId: null };
    if (ISO_TIME.test(json)) return { kind: "time", iso: json };
    if (ISO_DATE.test(json)) return { kind: "date", iso: json };
    if (DECIMAL.test(json)) return { kind: "number", text: plainNumber(json), exact: json };
    return { kind: "text", text: json };
  }
  if (Array.isArray(json)) return { kind: "list", items: json.map((item) => showUntyped(item, isParty, depth + 1)) };
  if (typeof json === "object") {
    const entries = Object.entries(json as Record<string, unknown>);
    const tag = (json as Record<string, unknown>).tag;
    if (entries.length === 2 && typeof tag === "string" && "value" in json)
      return { kind: "variant", type: null, constructor: tag, value: showUntyped((json as Record<string, unknown>).value, isParty, depth + 1) };
    if (entries.length === 0) return { kind: "unit" };
    return { kind: "record", type: null, fields: entries.map(([name, value]) => ({ name, value: showUntyped(value, isParty, depth + 1) })) };
  }
  return { kind: "json", value: json, note: "Not a JSON value Sandtable knows how to show." };
}

// ---------------------------------------------------------------------------------------------
// With types

export type TypeLookup = (key: string) => DamlDataType | undefined;

export function lookupIn(dataTypes: Readonly<Record<string, DamlDataType>>): TypeLookup {
  return (key) => (Object.hasOwn(dataTypes, key) ? dataTypes[key] : undefined);
}

type Env = ReadonlyMap<string, DamlType>;
const EMPTY: Env = new Map();

// Replaces type variables bound in `env`.
function subst(type: DamlType, env: Env): DamlType {
  switch (type.kind) {
    case "var":
      return env.get(type.name) ?? type;
    case "numeric":
      return type.scale.kind === "var" ? { kind: "numeric", scale: (env.get(type.scale.name) as typeof type.scale | undefined) ?? type.scale } : type;
    case "contractId":
    case "list":
    case "optional":
    case "textMap":
      return { ...type, of: subst(type.of, env) };
    case "genMap":
      return { kind: "genMap", key: subst(type.key, env), value: subst(type.value, env) };
    case "con":
      return { kind: "con", name: type.name, args: type.args.map((arg) => subst(arg, env)) };
    default:
      return type;
  }
}

export function describeType(type: DamlType): string {
  switch (type.kind) {
    case "unit":
      return "()";
    case "bool":
      return "Bool";
    case "int64":
      return "Int";
    case "numeric":
      return type.scale.kind === "nat" ? `Numeric ${type.scale.value}` : "Numeric";
    case "text":
      return "Text";
    case "timestamp":
      return "Time";
    case "date":
      return "Date";
    case "party":
      return "Party";
    case "contractId":
      return `ContractId ${describeType(type.of)}`;
    case "list":
      return `[${describeType(type.of)}]`;
    case "optional":
      return `Optional ${describeType(type.of)}`;
    case "textMap":
      return `TextMap ${describeType(type.of)}`;
    case "genMap":
      return `Map ${describeType(type.key)} ${describeType(type.value)}`;
    case "con":
      return [`${type.name.module}:${type.name.name}`, ...type.args.map(describeType)].join(" ");
    case "var":
      return type.name;
    case "nat":
      return String(type.value);
    case "unsupported":
      return "an unsupported type";
  }
}

function mismatch(value: unknown, type: DamlType, notes: string[], what?: string): ShownValue {
  const note = what ?? `Does not match the DAR's type ${describeType(type)}.`;
  notes.push(note);
  return { kind: "json", value, note };
}

function numberText(value: unknown): string | null {
  if (typeof value === "string" && DECIMAL.test(value)) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function showTyped(type: DamlType, value: unknown, lookup: TypeLookup, notes: string[] = [], env: Env = EMPTY, depth = 0): ShownValue {
  if (depth > MAX_DEPTH) return mismatch(value, type, notes, "Nested too deep to show field by field.");
  const t = subst(type, env);
  switch (t.kind) {
    case "unit":
      return value !== null && typeof value === "object" && !Array.isArray(value) ? { kind: "unit" } : mismatch(value, t, notes);
    case "bool":
      return typeof value === "boolean" ? { kind: "bool", value } : mismatch(value, t, notes);
    case "int64":
    case "numeric": {
      const text = numberText(value);
      return text === null ? mismatch(value, t, notes) : { kind: "number", text: plainNumber(text), exact: text };
    }
    case "text":
      return typeof value === "string" ? { kind: "text", text: value } : mismatch(value, t, notes);
    case "timestamp":
      return typeof value === "string" ? { kind: "time", iso: value } : mismatch(value, t, notes);
    case "date":
      return typeof value === "string" ? { kind: "date", iso: value } : mismatch(value, t, notes);
    case "party":
      return typeof value === "string" ? { kind: "party", id: value } : mismatch(value, t, notes);
    case "contractId": {
      if (typeof value !== "string") return mismatch(value, t, notes);
      return { kind: "contract", id: value, templateId: t.of.kind === "con" ? typeKey(t.of.name) : null };
    }
    case "list":
      return Array.isArray(value)
        ? { kind: "list", items: value.map((item) => showTyped(t.of, item, lookup, notes, EMPTY, depth + 1)) }
        : mismatch(value, t, notes);
    case "optional": {
      if (value === null || value === undefined) return { kind: "none" };
      // Optional (Optional a): [] is Some None, [x] is Some (Some x).
      if (t.of.kind === "optional") {
        if (!Array.isArray(value) || value.length > 1) return mismatch(value, t, notes);
        return { kind: "some", value: value.length === 0 ? { kind: "none" } : showTyped(t.of, value[0], lookup, notes, EMPTY, depth + 1) };
      }
      return showTyped(t.of, value, lookup, notes, EMPTY, depth + 1);
    }
    case "textMap": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return mismatch(value, t, notes);
      return {
        kind: "map",
        entries: Object.entries(value as Record<string, unknown>).map(([key, item]) => ({
          key: { kind: "text", text: key },
          value: showTyped(t.of, item, lookup, notes, EMPTY, depth + 1),
        })),
      };
    }
    case "genMap": {
      if (!Array.isArray(value) || !value.every((entry) => Array.isArray(entry) && entry.length === 2)) return mismatch(value, t, notes);
      return {
        kind: "map",
        entries: (value as [unknown, unknown][]).map(([key, item]) => ({
          key: showTyped(t.key, key, lookup, notes, EMPTY, depth + 1),
          value: showTyped(t.value, item, lookup, notes, EMPTY, depth + 1),
        })),
      };
    }
    case "con":
      return showCon(t, value, lookup, notes, depth);
    case "var":
      return mismatch(value, t, notes, `The DAR's type leaves ${t.name} open here, so it is shown as the node returned it.`);
    case "nat":
      return mismatch(value, t, notes);
    case "unsupported":
      return mismatch(value, t, notes, `The DAR's type could not be read: ${t.reason}`);
  }
}

function showCon(t: Extract<DamlType, { kind: "con" }>, value: unknown, lookup: TypeLookup, notes: string[], depth: number): ShownValue {
  const name = `${t.name.module}:${t.name.name}`;
  const definition = lookup(typeKey(t.name));
  if (definition === undefined) return mismatch(value, t, notes, `The DAR does not define ${name}, so it is shown as the node returned it.`);
  const env: Env = new Map(
    definition.kind === "enum" ? [] : definition.params.map((param, i): [string, DamlType] => [param, t.args[i] ?? { kind: "var", name: param }]),
  );
  switch (definition.kind) {
    case "record": {
      const fields = recordFields(definition.fields, value, lookup, notes, env, depth);
      return fields === null ? mismatch(value, t, notes) : { kind: "record", type: name, fields };
    }
    case "variant": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return mismatch(value, t, notes);
      const { tag, value: inner } = value as { tag?: unknown; value?: unknown };
      const constructor = definition.constructors.find((candidate) => candidate.name === tag);
      if (constructor === undefined) return mismatch(value, t, notes);
      return { kind: "variant", type: name, constructor: constructor.name, value: showTyped(constructor.type, inner, lookup, notes, env, depth + 1) };
    }
    case "enum":
      return typeof value === "string" && definition.constructors.includes(value)
        ? { kind: "enum", type: name, constructor: value }
        : mismatch(value, t, notes);
  }
}

// A record's fields in the order the type declares them. A field the node left out is shown as
// none when its type is optional (the node may leave out trailing empty optionals). Fields the type
// does not declare are kept, shown as JSON. Null when the value is not a record.
function recordFields(fields: readonly DamlField[], value: unknown, lookup: TypeLookup, notes: string[], env: Env, depth: number): ShownField[] | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const object = value as Record<string, unknown>;
  const shown: ShownField[] = fields.map((field) => {
    if (!Object.hasOwn(object, field.name)) {
      const type = subst(field.type, env);
      if (type.kind === "optional") return { name: field.name, value: { kind: "none" } };
      return { name: field.name, value: mismatch(undefined, type, notes, `The node returned no value for ${field.name}.`) };
    }
    return { name: field.name, value: showTyped(field.type, object[field.name], lookup, notes, env, depth + 1) };
  });
  for (const [name, extra] of Object.entries(object)) {
    if (fields.some((field) => field.name === name)) continue;
    const note = `${name} is not a field of the DAR's type.`;
    notes.push(note);
    shown.push({ name, value: { kind: "json", value: extra, note } });
  }
  return shown;
}

// ---------------------------------------------------------------------------------------------
// Contracts and choices

function untyped(value: unknown, isParty: (text: string) => boolean, why: string): Decoded {
  return { value: showUntyped(value, isParty), typed: false, notes: [why] };
}

function whyUntyped(types: TemplateTypesResponse | undefined): string {
  if (types === undefined) return "The template's types are being read.";
  if (types.status === "no-dar") return types.reason;
  if (types.status === "unknown") return `The template's types could not be read: ${types.reason}`;
  return "The DAR does not describe this template's fields.";
}

// A contract's create arguments, decoded with the template's types when Sandtable has them.
export function decodeArguments(payload: unknown, types: TemplateTypesResponse | undefined, isParty: (text: string) => boolean): Decoded {
  if (types?.status !== "read" || types.fields === null) return untyped(payload, isParty, whyUntyped(types));
  const notes: string[] = [];
  const lookup = lookupIn(types.dataTypes);
  const fields = recordFields(types.fields, payload, lookup, notes, EMPTY, 0);
  if (fields === null) return untyped(payload, isParty, `The DAR's type ${types.module}:${types.name} is a record, but the node's value is not.`);
  return { value: { kind: "record", type: `${types.module}:${types.name}`, fields }, typed: true, notes };
}

export function findChoice(types: TemplateTypesResponse | undefined, choice: string): DamlChoice | null {
  return types?.status === "read" ? (types.choices.find((candidate) => candidate.name === choice) ?? null) : null;
}

// A choice's argument or result, decoded with the choice's types when Sandtable has them. Choices
// of interfaces are not among a template's, so they are shown as the node returned them.
export function decodeChoiceValue(
  value: unknown,
  types: TemplateTypesResponse | undefined,
  choice: string,
  part: "argument" | "result",
  isParty: (text: string) => boolean,
): Decoded {
  const found = findChoice(types, choice);
  if (types?.status !== "read") return untyped(value, isParty, whyUntyped(types));
  if (found === null)
    return untyped(value, isParty, `The DAR's template ${types.module}:${types.name} has no choice ${choice}, so it may belong to an interface.`);
  const notes: string[] = [];
  return { value: showTyped(found[part], value, lookupIn(types.dataTypes), notes), typed: true, notes };
}

// ---------------------------------------------------------------------------------------------
// Text, for table cells and summaries

// A value in one line: parties by alias, records as "name: value" pairs, long lists cut short.
export function valueText(value: ShownValue, aliasOf: (party: string) => string | null, max = 120): string {
  const text = oneLine(value, aliasOf, 0);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function oneLine(value: ShownValue, aliasOf: (party: string) => string | null, depth: number): string {
  switch (value.kind) {
    case "unit":
      return "()";
    case "bool":
      return value.value ? "true" : "false";
    case "number":
      return value.text;
    case "text":
      return depth === 0 ? value.text : JSON.stringify(value.text);
    case "party":
      return aliasOf(value.id) ?? shortText(value.id, 20);
    case "contract":
      return shortText(value.id, 12);
    case "time":
    case "date":
      return value.iso;
    case "record":
      return `${depth === 0 ? "" : "{"}${value.fields.map((field) => `${field.name}: ${oneLine(field.value, aliasOf, depth + 1)}`).join(", ")}${depth === 0 ? "" : "}"}`;
    case "variant":
      return value.value.kind === "unit" ? value.constructor : `${value.constructor} ${oneLine(value.value, aliasOf, depth + 1)}`;
    case "enum":
      return value.constructor;
    case "list":
      return `[${value.items
        .slice(0, 5)
        .map((item) => oneLine(item, aliasOf, depth + 1))
        .join(", ")}${value.items.length > 5 ? `, and ${value.items.length - 5} more` : ""}]`;
    case "none":
      return "none";
    case "some":
      return `some ${oneLine(value.value, aliasOf, depth + 1)}`;
    case "map":
      return `{${value.entries.map((entry) => `${oneLine(entry.key, aliasOf, depth + 1)} → ${oneLine(entry.value, aliasOf, depth + 1)}`).join(", ")}}`;
    case "json":
      return safeJson(value.value);
  }
}

function shortText(text: string, keep: number): string {
  return text.length <= keep + 1 ? text : `${text.slice(0, keep)}…`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
