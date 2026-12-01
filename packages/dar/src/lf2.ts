// A decoded Daml-LF 2 package (daml_lf_2.Package) turned into the model's DamlPackage: its modules,
// templates with their fields, choices, keys, and signatories, interfaces, and serializable data
// types.
//
// Daml-LF 2 interns what repeats. Strings are indexes into `interned_strings`, dotted names into
// `interned_dotted_names` (lists of string indexes), and types may be `interned_type`, an index into
// `interned_types`, whose entries only refer to entries before them. Packages are referenced as the
// package itself, an interned string holding a package id, or an index into `package_imports`.
//
// Anything that cannot be resolved is recorded as a problem with where it is, and the type is
// marked `unsupported`. Nothing is guessed.

import type {
  DamlChoice,
  DamlDataType,
  DamlField,
  DamlInterface,
  DamlModule,
  DamlPackage,
  DamlProblem,
  DamlTemplate,
  DamlType,
  DamlTypeName,
} from "@sandtable/model";
import { bigint, bool, int, ints, message, messages, oneof, strs, type DecodedMessage, type DecodedValue } from "./protobuf.ts";

// daml_lf_2.BuiltinType numbers, from daml_lf2.proto.
const BUILTIN: Readonly<Record<number, string>> = {
  0: "UNIT",
  1: "BOOL",
  2: "INT64",
  3: "DATE",
  4: "TIMESTAMP",
  5: "NUMERIC",
  6: "PARTY",
  7: "TEXT",
  8: "CONTRACT_ID",
  9: "OPTIONAL",
  10: "LIST",
  11: "GENMAP",
  13: "ANY",
  14: "ANY_EXCEPTION",
  15: "TYPE_REP",
  16: "ARROW",
  17: "UPDATE",
  18: "FAILURE_CATEGORY",
  19: "TEXTMAP",
  1002: "BIGNUMERIC",
  1003: "ROUNDING_MODE",
};

class LfError extends Error {}

// What reading a template's signatories and observers needs, supplied by the caller: the
// expressions stay undecoded until it asks.
export interface PartyReader {
  partyFields(context: Lf2Context, template: DamlTypeName, expression: Uint8Array | null, fields: DamlField[] | null): DamlTemplate["signatories"];
}

export class Lf2Context {
  readonly packageId: string;
  readonly problems: DamlProblem[] = [];
  private readonly strings: string[];
  private readonly dotted: DecodedMessage[];
  private readonly internedTypes: DecodedMessage[];
  private readonly imports: string[] | null;
  private readonly typeCache = new Map<number, DamlType | "resolving">();
  private readonly modules: DecodedMessage[];
  private readonly internedExprs: readonly DecodedValue[];
  private values: Map<string, Uint8Array> | null = null;

  constructor(packageId: string, pkg: DecodedMessage) {
    this.packageId = packageId;
    this.modules = messages(pkg, "modules");
    const exprs = pkg["interned_exprs"];
    this.internedExprs = Array.isArray(exprs) ? exprs : [];
    this.strings = strs(pkg, "interned_strings");
    this.dotted = messages(pkg, "interned_dotted_names");
    this.internedTypes = messages(pkg, "interned_types");
    const imports = message(pkg, "package_imports");
    this.imports = imports === null ? null : strs(imports, "imported_packages");
  }

  string(index: number): string {
    const value = this.strings[index];
    if (value === undefined) throw new LfError(`interned string ${index} does not exist (the package has ${this.strings.length})`);
    return value;
  }

  dottedName(index: number): string {
    const entry = this.dotted[index];
    if (entry === undefined) throw new LfError(`interned dotted name ${index} does not exist (the package has ${this.dotted.length})`);
    return ints(entry, "segments_interned_str")
      .map((segment) => this.string(segment))
      .join(".");
  }

  packageRef(ref: DecodedMessage | null): string {
    if (ref === null) throw new LfError("a module reference has no package");
    switch (oneof(ref, "Sum")) {
      case "self_package_id":
        return this.packageId;
      case "imported_package_id_interned_str":
        return this.string(int(ref, "imported_package_id_interned_str"));
      case "package_import_id": {
        const index = int(ref, "package_import_id");
        const id = this.imports?.[index];
        if (id === undefined) throw new LfError(`package import ${index} does not exist`);
        return id;
      }
      default:
        throw new LfError("a package reference names no package");
    }
  }

  typeName(tycon: DecodedMessage | null): DamlTypeName {
    if (tycon === null) throw new LfError("a type constructor reference is empty");
    const module = message(tycon, "module");
    if (module === null) throw new LfError("a type constructor reference has no module");
    return {
      packageId: this.packageRef(message(module, "package_id")),
      module: this.dottedName(int(module, "module_name_interned_dname")),
      name: this.dottedName(int(tycon, "name_interned_dname")),
    };
  }

  // A type, with any arguments applied to it from outside (Daml-LF 2.dev's TApp). A type that cannot
  // be described is `unsupported` with the reason, never a guess.
  type(from: DecodedMessage | null, applied: DamlType[] = []): DamlType {
    if (from === null) return unsupported("the type is missing");
    try {
      return this.typeOf(from, applied);
    } catch (error) {
      if (error instanceof LfError) return unsupported(error.message);
      throw error;
    }
  }

  private typeOf(from: DecodedMessage, applied: DamlType[]): DamlType {
    const sum = oneof(from, "Sum");
    switch (sum) {
      case "interned_type": {
        const index = int(from, "interned_type");
        if (applied.length > 0) return this.typeOf(this.internedType(index), applied);
        const cached = this.typeCache.get(index);
        if (cached === "resolving") throw new LfError(`interned type ${index} refers to itself`);
        if (cached !== undefined) return cached;
        this.typeCache.set(index, "resolving");
        try {
          const resolved = this.type(this.internedType(index));
          this.typeCache.set(index, resolved);
          return resolved;
        } catch (error) {
          this.typeCache.delete(index);
          throw error;
        }
      }
      case "builtin": {
        const builtin = message(from, "builtin") ?? {};
        const args = [...messages(builtin, "args").map((arg) => this.type(arg)), ...applied];
        return builtinType(int(builtin, "builtin"), args);
      }
      case "con": {
        const con = message(from, "con") ?? {};
        return { kind: "con", name: this.typeName(message(con, "tycon")), args: [...messages(con, "args").map((arg) => this.type(arg)), ...applied] };
      }
      case "var": {
        const variable = message(from, "var") ?? {};
        const args = [...messages(variable, "args"), ...applied];
        const name = this.string(int(variable, "var_interned_str"));
        if (args.length > 0) return unsupported(`the type variable ${name} is applied to arguments, which no serializable type does`);
        return { kind: "var", name };
      }
      case "nat": {
        if (applied.length > 0) return unsupported("a type-level number is applied to arguments");
        const value = bigint(from, "nat");
        if (value < 0n || value > 37n) return unsupported(`the type-level number ${value} is outside 0 to 37`);
        return { kind: "nat", value: Number(value) };
      }
      case "tapp": {
        const tapp = message(from, "tapp") ?? {};
        return this.typeOf(message(tapp, "lhs") ?? {}, [this.type(message(tapp, "rhs")), ...applied]);
      }
      case "syn":
        return unsupported("a type synonym, which serializable types do not use");
      case "forall":
        return unsupported("a polymorphic type (forall), which is not serializable");
      case "struct":
        return unsupported("a structural record type, which is not serializable");
      default:
        return unsupported(sum === null ? "the type is empty" : `the type form ${sum} is not known to this reader`);
    }
  }

  private internedType(index: number): DecodedMessage {
    const entry = this.internedTypes[index];
    if (entry === undefined) throw new LfError(`interned type ${index} does not exist (the package has ${this.internedTypes.length})`);
    return entry;
  }

  // The undecoded expression of a value defined in this package, by module and name.
  value(module: string, name: string): Uint8Array | null {
    if (this.values === null) {
      this.values = new Map();
      for (const mod of this.modules) {
        const moduleName = this.dottedName(int(mod, "name_interned_dname"));
        for (const def of messages(mod, "values")) {
          const expr = def["expr"];
          const named = message(def, "name_with_type");
          if (named !== null && expr instanceof Uint8Array) this.values.set(`${moduleName}:${this.dottedName(int(named, "name_interned_dname"))}`, expr);
        }
      }
    }
    return this.values.get(`${module}:${name}`) ?? null;
  }

  // The undecoded expression at an index of the package's interned expressions.
  internedExpr(index: number): Uint8Array {
    const entry = this.internedExprs[index];
    if (!(entry instanceof Uint8Array)) throw new LfError(`interned expression ${index} does not exist (the package has ${this.internedExprs.length})`);
    return entry;
  }

  problem(where: string, error: unknown): void {
    this.problems.push({ where, message: error instanceof Error ? error.message : String(error) });
  }
}

function unsupported(reason: string): DamlType {
  return { kind: "unsupported", reason };
}

function builtinType(code: number, args: DamlType[]): DamlType {
  const name = BUILTIN[code] ?? `builtin ${code}`;
  const arity = (count: number): void => {
    if (args.length !== count) throw new LfError(`${name} takes ${count} type argument${count === 1 ? "" : "s"}, not ${args.length}`);
  };
  switch (name) {
    case "UNIT":
      arity(0);
      return { kind: "unit" };
    case "BOOL":
      arity(0);
      return { kind: "bool" };
    case "INT64":
      arity(0);
      return { kind: "int64" };
    case "DATE":
      arity(0);
      return { kind: "date" };
    case "TIMESTAMP":
      arity(0);
      return { kind: "timestamp" };
    case "PARTY":
      arity(0);
      return { kind: "party" };
    case "TEXT":
      arity(0);
      return { kind: "text" };
    case "NUMERIC": {
      arity(1);
      const scale = args[0];
      if (scale?.kind === "nat" || scale?.kind === "var") return { kind: "numeric", scale };
      return unsupported("NUMERIC's scale is neither a number nor a type variable");
    }
    case "CONTRACT_ID":
      arity(1);
      return { kind: "contractId", of: args[0] as DamlType };
    case "OPTIONAL":
      arity(1);
      return { kind: "optional", of: args[0] as DamlType };
    case "LIST":
      arity(1);
      return { kind: "list", of: args[0] as DamlType };
    case "TEXTMAP":
      arity(1);
      return { kind: "textMap", of: args[0] as DamlType };
    case "GENMAP":
      arity(2);
      return { kind: "genMap", key: args[0] as DamlType, value: args[1] as DamlType };
    default:
      return unsupported(`${name}, a builtin type that is not serializable`);
  }
}

function fieldsOf(context: Lf2Context, from: DecodedMessage | null, where: string): DamlField[] {
  if (from === null) return [];
  return messages(from, "fields").map((field, index) => {
    let name: string;
    try {
      name = context.string(int(field, "field_interned_str"));
    } catch (error) {
      context.problem(`${where}, field ${index}`, error);
      name = `#${index}`;
    }
    const type = context.type(message(field, "type"));
    for (const reason of unsupportedIn(type)) context.problem(`${where}, field ${name}`, reason);
    return { name, type };
  });
}

// Every unsupported type inside a type, so a problem is recorded where it appears.
function unsupportedIn(type: DamlType): string[] {
  switch (type.kind) {
    case "unsupported":
      return [type.reason];
    case "contractId":
    case "list":
    case "optional":
    case "textMap":
      return unsupportedIn(type.of);
    case "genMap":
      return [...unsupportedIn(type.key), ...unsupportedIn(type.value)];
    case "con":
      return type.args.flatMap(unsupportedIn);
    default:
      return [];
  }
}

function dataType(context: Lf2Context, def: DecodedMessage, where: string): DamlDataType | null {
  const name = context.dottedName(int(def, "name_interned_dname"));
  const at = `${where}:${name}`;
  const params = messages(def, "params").map((param) => context.string(int(param, "var_interned_str")));
  switch (oneof(def, "DataCons")) {
    case "record":
      return { kind: "record", name, params, fields: fieldsOf(context, message(def, "record"), at) };
    case "variant":
      return { kind: "variant", name, params, constructors: fieldsOf(context, message(def, "variant"), at) };
    case "enum":
      return { kind: "enum", name, constructors: ints(message(def, "enum") ?? {}, "constructors_interned_str").map((index) => context.string(index)) };
    case "interface":
      // An interface's data type only names it. The interface itself is described from DefInterface.
      return null;
    default:
      throw new LfError("the data type has no constructors of any kind");
  }
}

function choice(context: Lf2Context, def: DecodedMessage, where: string): DamlChoice {
  const name = context.string(int(def, "name_interned_str"));
  const at = `${where}, choice ${name}`;
  const argument = context.type(message(message(def, "arg_binder") ?? {}, "type"));
  const result = context.type(message(def, "ret_type"));
  for (const reason of unsupportedIn(argument)) context.problem(`${at}, argument`, reason);
  for (const reason of unsupportedIn(result)) context.problem(`${at}, result`, reason);
  return { name, consuming: bool(def, "consuming"), argument, result };
}

function expressionBytes(def: DecodedMessage, name: string): Uint8Array | null {
  const value = def[name];
  return value instanceof Uint8Array ? value : null;
}

export interface Lf2Input {
  packageId: string;
  // "2.1", from the archive payload's minor version.
  lfVersion: string;
  // The decoded daml_lf_2.Package, with expressions left as bytes.
  pkg: DecodedMessage;
  parties: PartyReader;
}

export function describeLf2Package({ packageId, lfVersion, pkg, parties }: Lf2Input): DamlPackage {
  const context = new Lf2Context(packageId, pkg);
  let name: string | null = null;
  let version: string | null = null;
  let upgrades: string | null = null;
  const metadata = message(pkg, "metadata");
  if (metadata === null) {
    context.problem("package metadata", "the package has no metadata, so its name and version are unknown");
  } else {
    try {
      name = context.string(int(metadata, "name_interned_str"));
      version = context.string(int(metadata, "version_interned_str"));
      const upgraded = message(metadata, "upgraded_package_id");
      if (upgraded !== null) upgrades = context.string(int(upgraded, "upgraded_package_id_interned_str"));
    } catch (error) {
      context.problem("package metadata", error);
    }
  }

  const modules: DamlModule[] = [];
  messages(pkg, "modules").forEach((mod, moduleIndex) => {
    let moduleName: string;
    try {
      moduleName = context.dottedName(int(mod, "name_interned_dname"));
    } catch (error) {
      context.problem(`module ${moduleIndex}`, error);
      return;
    }
    const dataTypes: DamlDataType[] = [];
    for (const def of messages(mod, "data_types")) {
      // Only serializable data types can appear in contracts and choices. The rest, such as the
      // dictionaries of type classes, are left out.
      if (!bool(def, "serializable")) continue;
      try {
        const described = dataType(context, def, moduleName);
        if (described !== null) dataTypes.push(described);
      } catch (error) {
        context.problem(`${moduleName}, data type`, error);
      }
    }

    const templates: DamlTemplate[] = [];
    for (const def of messages(mod, "templates")) {
      let templateName: string;
      try {
        templateName = context.dottedName(int(def, "tycon_interned_dname"));
      } catch (error) {
        context.problem(`${moduleName}, template`, error);
        continue;
      }
      const at = `${moduleName}:${templateName}`;
      const record = dataTypes.find((candidate) => candidate.name === templateName);
      const fields = record?.kind === "record" ? record.fields : null;
      if (fields === null) context.problem(at, "the module has no record for the template's contract arguments");
      const self: DamlTypeName = { packageId, module: moduleName, name: templateName };
      const choices: DamlChoice[] = [];
      for (const choiceDef of messages(def, "choices")) {
        try {
          choices.push(choice(context, choiceDef, at));
        } catch (error) {
          context.problem(`${at}, choice`, error);
        }
      }
      const implementsList: DamlTypeName[] = [];
      for (const impl of messages(def, "implements")) {
        try {
          implementsList.push(context.typeName(message(impl, "interface")));
        } catch (error) {
          context.problem(`${at}, implements`, error);
        }
      }
      const keyDef = message(def, "key");
      const key = keyDef === null ? null : context.type(message(keyDef, "type"));
      if (key !== null) for (const reason of unsupportedIn(key)) context.problem(`${at}, key`, reason);
      templates.push({
        name: templateName,
        fields,
        signatories: parties.partyFields(context, self, expressionBytes(def, "signatories"), fields),
        observers: parties.partyFields(context, self, expressionBytes(def, "observers"), fields),
        key,
        choices,
        implements: implementsList,
      });
    }

    const interfaces: DamlInterface[] = [];
    for (const def of messages(mod, "interfaces")) {
      try {
        const interfaceName = context.dottedName(int(def, "tycon_interned_dname"));
        const at = `${moduleName}:${interfaceName}`;
        const view = context.type(message(def, "view"));
        for (const reason of unsupportedIn(view)) context.problem(`${at}, view`, reason);
        const choices: DamlChoice[] = [];
        for (const choiceDef of messages(def, "choices")) {
          try {
            choices.push(choice(context, choiceDef, at));
          } catch (error) {
            context.problem(`${at}, choice`, error);
          }
        }
        interfaces.push({ name: interfaceName, view, choices, requires: messages(def, "requires").map((ref) => context.typeName(ref)) });
      } catch (error) {
        context.problem(`${moduleName}, interface`, error);
      }
    }

    modules.push({ name: moduleName, templates, interfaces, dataTypes });
  });

  return { packageId, name, version, lfVersion, upgrades, modules, problems: context.problems };
}
