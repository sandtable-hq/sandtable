// Forms generated from DAR types (PLAN.md section 18, M3). From a template's record or a choice's
// argument type, read from the DAR by packages/dar, this builds a form description: one node per
// value, with its kind, whether it is required, the choices of an enum or a variant, and the fields
// of nested records. Type parameters are substituted where a generic data type is applied, and a
// record that contains itself stops at a JSON field instead of growing without end.
//
// The values a form holds, and their conversion to and from the JSON Ledger API's encoding, are in
// daml-json.ts. Pure: no Node or browser imports.

import type { DamlDataType, DamlType, DamlTypeName } from "@sandtable/model";

// "<package id>:<module>:<name>", the key of a data type in DamlTypesResponse.dataTypes.
export function typeKey(name: DamlTypeName): string {
  return `${name.packageId}:${name.module}:${name.name}`;
}

export type DataTypeLookup = (name: DamlTypeName) => DamlDataType | undefined;

export function lookupIn(dataTypes: Readonly<Record<string, DamlDataType>>): DataTypeLookup {
  return (name) => dataTypes[typeKey(name)];
}

// Replaces type variables bound by a data type's parameters with the arguments it is applied to.
export function substitute(type: DamlType, bindings: ReadonlyMap<string, DamlType>): DamlType {
  switch (type.kind) {
    case "var":
      return bindings.get(type.name) ?? type;
    case "numeric": {
      if (type.scale.kind === "nat") return type;
      const bound = bindings.get(type.scale.name);
      return bound?.kind === "nat" || bound?.kind === "var" ? { kind: "numeric", scale: bound } : type;
    }
    case "contractId":
    case "list":
    case "optional":
    case "textMap":
      return { kind: type.kind, of: substitute(type.of, bindings) };
    case "genMap":
      return { kind: "genMap", key: substitute(type.key, bindings), value: substitute(type.value, bindings) };
    case "con":
      return { kind: "con", name: type.name, args: type.args.map((arg) => substitute(arg, bindings)) };
    default:
      return type;
  }
}

// A type as it reads in Daml, for labels: "Party", "Numeric 10", "[Party]", "Optional Text",
// "ContractId Splice.Amulet:Amulet", "Map Party Text", "Foo Int64".
export function typeText(type: DamlType): string {
  const wrap = (inner: DamlType): string => {
    const text = typeText(inner);
    return /\s/.test(text) && !text.startsWith("[") ? `(${text})` : text;
  };
  switch (type.kind) {
    case "unit":
      return "()";
    case "bool":
      return "Bool";
    case "int64":
      return "Int";
    case "numeric":
      return type.scale.kind === "nat" ? (type.scale.value === 10 ? "Decimal" : `Numeric ${type.scale.value}`) : `Numeric ${type.scale.name}`;
    case "text":
      return "Text";
    case "timestamp":
      return "Time";
    case "date":
      return "Date";
    case "party":
      return "Party";
    case "contractId":
      return `ContractId ${wrap(type.of)}`;
    case "list":
      return `[${typeText(type.of)}]`;
    case "optional":
      return `Optional ${wrap(type.of)}`;
    case "textMap":
      return `TextMap ${wrap(type.of)}`;
    case "genMap":
      return `Map ${wrap(type.key)} ${wrap(type.value)}`;
    case "con":
      return [`${type.name.module}:${type.name.name}`, ...type.args.map(wrap)].join(" ");
    case "var":
      return type.name;
    case "nat":
      return String(type.value);
    case "unsupported":
      return "(not readable)";
  }
}

// ---------------------------------------------------------------------------------------------
// Form description

export interface FormField {
  name: string;
  // Everything but an Optional must be given. An Optional may be left empty (None).
  required: boolean;
  node: FormNode;
}

export type FormNode =
  | { kind: "unit"; type: string }
  | { kind: "bool"; type: string }
  | { kind: "text"; type: string }
  | { kind: "party"; type: string }
  | { kind: "int64"; type: string }
  | { kind: "numeric"; type: string; scale: number }
  | { kind: "timestamp"; type: string }
  | { kind: "date"; type: string }
  // `type` says what the contract id points to, as text.
  | { kind: "contractId"; type: string }
  | { kind: "enum"; type: string; constructors: string[] }
  | { kind: "record"; type: string; fields: FormField[] }
  // Each constructor takes one value: a record for one declared with fields, unit for one without.
  | { kind: "variant"; type: string; constructors: FormField[] }
  | { kind: "optional"; type: string; of: FormNode }
  | { kind: "list"; type: string; of: FormNode }
  | { kind: "textMap"; type: string; of: FormNode }
  | { kind: "genMap"; type: string; key: FormNode; value: FormNode }
  // A value the form cannot offer fields for, edited as JSON text: a type that contains itself, a
  // definition the DAR does not hold, or a type the reader could not describe.
  | { kind: "json"; type: string; reason: string };

export interface FormOptions {
  // How deeply records and variants nest before the form falls back to JSON. Defaults to 12.
  maxDepth?: number;
}

export function formFor(type: DamlType, lookup: DataTypeLookup, options: FormOptions = {}): FormNode {
  const maxDepth = options.maxDepth ?? 12;

  function build(current: DamlType, path: readonly string[]): FormNode {
    const text = typeText(current);
    switch (current.kind) {
      case "unit":
      case "bool":
      case "text":
      case "party":
      case "int64":
      case "timestamp":
      case "date":
        return { kind: current.kind, type: text };
      case "numeric":
        return current.scale.kind === "nat"
          ? { kind: "numeric", type: text, scale: current.scale.value }
          : { kind: "json", type: text, reason: `the scale of this Numeric is the type variable ${current.scale.name}, which nothing applied` };
      case "contractId":
        return { kind: "contractId", type: typeText(current.of) };
      case "list":
        return { kind: "list", type: text, of: build(current.of, path) };
      case "optional":
        return { kind: "optional", type: text, of: build(current.of, path) };
      case "textMap":
        return { kind: "textMap", type: text, of: build(current.of, path) };
      case "genMap":
        return { kind: "genMap", type: text, key: build(current.key, path), value: build(current.value, path) };
      case "var":
        return { kind: "json", type: text, reason: `the type variable ${current.name} is not applied to a type` };
      case "nat":
        return { kind: "json", type: text, reason: "a type-level number is not a value" };
      case "unsupported":
        return { kind: "json", type: text, reason: `the reader could not describe this type: ${current.reason}` };
      case "con": {
        if (path.includes(text)) return { kind: "json", type: text, reason: `${text} contains itself, so its form would not end` };
        if (path.length >= maxDepth) return { kind: "json", type: text, reason: `nested more than ${maxDepth} deep` };
        const definition = lookup(current.name);
        if (definition === undefined) return { kind: "json", type: text, reason: `the DAR holds no definition of ${current.name.module}:${current.name.name}` };
        const next = [...path, text];
        if (definition.kind === "enum") return { kind: "enum", type: text, constructors: definition.constructors };
        if (definition.params.length !== current.args.length)
          return { kind: "json", type: text, reason: `${definition.name} takes ${definition.params.length} type arguments, not ${current.args.length}` };
        const bindings = new Map(definition.params.map((param, index): [string, DamlType] => [param, current.args[index] as DamlType]));
        const fields = (definition.kind === "record" ? definition.fields : definition.constructors).map((field): FormField => {
          const node = build(substitute(field.type, bindings), next);
          return { name: field.name, required: node.kind !== "optional", node };
        });
        return definition.kind === "record" ? { kind: "record", type: text, fields } : { kind: "variant", type: text, constructors: fields };
      }
    }
  }

  return build(type, []);
}

// How many fields a form shows, nested ones included, for deciding whether to offer it.
export function countFields(node: FormNode): number {
  switch (node.kind) {
    case "record":
      return node.fields.reduce((sum, field) => sum + countFields(field.node), 0);
    case "variant":
      return 1 + Math.max(0, ...node.constructors.map((field) => countFields(field.node)));
    case "optional":
    case "list":
    case "textMap":
      return countFields(node.of);
    case "genMap":
      return countFields(node.key) + countFields(node.value);
    case "unit":
      return 0;
    default:
      return 1;
  }
}

// Whether any part of the form falls back to JSON text.
export function hasJsonFields(node: FormNode): boolean {
  switch (node.kind) {
    case "json":
      return true;
    case "record":
      return node.fields.some((field) => hasJsonFields(field.node));
    case "variant":
      return node.constructors.some((field) => hasJsonFields(field.node));
    case "optional":
    case "list":
    case "textMap":
      return hasJsonFields(node.of);
    case "genMap":
      return hasJsonFields(node.key) || hasJsonFields(node.value);
    default:
      return false;
  }
}
