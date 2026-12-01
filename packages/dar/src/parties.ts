// Which fields of a template's record its signatories and observers are read from, by walking the
// compiled expressions. damlc compiles `signatory sv` to a call of a value in the same package,
// roughly `$$csignatory this`, where
//
//   $$csignatory = \this -> let ds = this.sv in toParties ds
//
// so the walk follows values of the same package and collects every projection of a field from the
// template's record. A template without observers compiles to `\this -> []`, which reads no field.
//
// Daml-LF 2 has no party literals, so within a pure expression parties come from the contract's
// fields or from text converted with TEXT_TO_PARTY. An expression that uses TEXT_TO_PARTY, refers to
// a value this package does not define, or is larger than the walk allows is reported as not
// readable. Functions of other packages, such as toParties, are assumed to combine their arguments
// and not to make parties of their own; the walk cannot look inside them.

import type { DamlField, DamlPartyFields, DamlType, DamlTypeName } from "@sandtable/model";
import type { Lf2Context, PartyReader } from "./lf2.ts";
import { int, message, oneof, type DecodedMessage, type DecodedValue, type ProtoDecoder } from "./protobuf.ts";
import { LF2_EXPR } from "./schema.ts";

// daml_lf_2.BuiltinFunction.TEXT_TO_PARTY.
const TEXT_TO_PARTY = 28;
const MAX_VALUES = 256;
const MAX_NODES = 50_000;

class Unreadable extends Error {}

function sameName(a: DamlTypeName, b: DamlTypeName): boolean {
  return a.packageId === b.packageId && a.module === b.module && a.name === b.name;
}

// Fields whose type cannot hold a party are left out: a condition such as `if this.active` reads a
// field without making it a signatory.
function mayHoldParty(type: DamlType): boolean {
  switch (type.kind) {
    case "party":
    case "con":
    case "var":
    case "unsupported":
      return true;
    case "list":
    case "optional":
    case "textMap":
      return mayHoldParty(type.of);
    case "genMap":
      return mayHoldParty(type.key) || mayHoldParty(type.value);
    default:
      return false;
  }
}

export function createPartyReader(decoder: ProtoDecoder): PartyReader {
  return {
    partyFields(context: Lf2Context, template: DamlTypeName, expression: Uint8Array | null, fields: DamlField[] | null): DamlPartyFields {
      if (expression === null) return { readable: true, fields: [] };
      const read = new Set<string>();
      const followed = new Set<string>();
      let nodes = 0;
      const follow = (key: string): void => {
        followed.add(key);
        if (followed.size > MAX_VALUES) throw new Unreadable(`the expression refers to more than ${MAX_VALUES} values and interned expressions`);
      };

      const walkExpression = (bytes: Uint8Array): void => walk(decoder.decode(LF2_EXPR, bytes));

      const walk = (value: DecodedValue): void => {
        if (++nodes > MAX_NODES) throw new Unreadable(`the expression is larger than the ${MAX_NODES} nodes the reader walks`);
        if (Array.isArray(value)) {
          for (const item of value) walk(item);
          return;
        }
        if (typeof value !== "object" || value instanceof Uint8Array) return;
        const node = value as DecodedMessage;
        switch (oneof(node, "Sum")) {
          case "rec_proj": {
            const projection = message(node, "rec_proj") ?? {};
            const tycon = message(message(projection, "tycon") ?? {}, "tycon");
            if (tycon !== null && sameName(context.typeName(tycon), template)) read.add(context.string(int(projection, "field_interned_str")));
            break;
          }
          case "val": {
            const ref = context.typeName(message(node, "val"));
            if (ref.packageId !== context.packageId) break;
            const key = `${ref.module}:${ref.name}`;
            if (followed.has(key)) break;
            follow(key);
            const body = context.value(ref.module, ref.name);
            if (body === null) throw new Unreadable(`it refers to ${key}, which the package does not define`);
            walkExpression(body);
            break;
          }
          case "interned_expr": {
            const index = int(node, "interned_expr");
            const key = `#${index}`;
            if (followed.has(key)) break;
            follow(key);
            walkExpression(context.internedExpr(index));
            break;
          }
          case "builtin":
            if (int(node, "builtin") === TEXT_TO_PARTY) throw new Unreadable("it converts text to a party, so its parties do not all come from fields");
            break;
        }
        for (const child of Object.values(node)) if (child !== undefined && typeof child === "object") walk(child);
      };

      try {
        walkExpression(expression);
      } catch (error) {
        return { readable: false, reason: error instanceof Error ? error.message : String(error) };
      }
      const types = new Map((fields ?? []).map((field) => [field.name, field.type]));
      const partyFields = [...read].filter((name) => {
        const type = types.get(name);
        return type === undefined || mayHoldParty(type);
      });
      // In the order the record declares them.
      const order = (fields ?? []).map((field) => field.name);
      partyFields.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      return { readable: true, fields: partyFields };
    },
  };
}
