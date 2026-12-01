// What a DAR declares, read from its Daml-LF packages: templates and their choices, interfaces, and
// data types with the types of their fields. Our own types, independent of the Daml-LF protobuf
// format, which only packages/dar reads. Command forms are generated from these (PLAN.md section 18,
// M3: forms generated from DAR types).
//
// Nothing here is guessed. A part the reader could not decode is marked: a type it cannot describe
// is `unsupported` with the reason, and a package lists its problems.

// A data type, template, or interface by its fully qualified name.
export interface DamlTypeName {
  packageId: string;
  // Dotted module name, such as "Splice.ValidatorOnboarding".
  module: string;
  // Dotted entity name, such as "UsedSecret", or "Foo.Bar" for the record of a variant constructor
  // declared with fields.
  name: string;
}

// A type variable, bound by the parameters of the data type it appears in.
export interface DamlTypeVariable {
  kind: "var";
  name: string;
}

// A type-level number. Only the scale of a Numeric is one.
export interface DamlNat {
  kind: "nat";
  value: number;
}

// The types a template field, a choice argument, or a choice result can have: Daml-LF's
// serializable types.
export type DamlType =
  | { kind: "unit" }
  | { kind: "bool" }
  | { kind: "int64" }
  // Numeric with its scale: Decimal is Numeric 10. A generic data type may leave the scale as a
  // variable until it is applied.
  | { kind: "numeric"; scale: DamlNat | DamlTypeVariable }
  | { kind: "text" }
  | { kind: "timestamp" }
  | { kind: "date" }
  | { kind: "party" }
  // A contract id of a template or interface, usually a `con`. A variable in generic data types.
  | { kind: "contractId"; of: DamlType }
  | { kind: "list"; of: DamlType }
  | { kind: "optional"; of: DamlType }
  // A map with text keys, Daml's TextMap.
  | { kind: "textMap"; of: DamlType }
  // A map with keys of any serializable type, Daml's Map (Daml-LF's GenMap).
  | { kind: "genMap"; key: DamlType; value: DamlType }
  // A record, variant, enum, or interface by name, applied to the type arguments its parameters take.
  | { kind: "con"; name: DamlTypeName; args: DamlType[] }
  | DamlTypeVariable
  | DamlNat
  // A type the reader could not describe, such as a type synonym or a builtin that is not
  // serializable, with the reason.
  | { kind: "unsupported"; reason: string };

export interface DamlField {
  name: string;
  type: DamlType;
}

// A serializable data type of a module. Records and variants name the type parameters their field
// types use as `var`s. A variant constructor has exactly one argument type; one declared with fields
// takes a record named "<Variant>.<Constructor>".
export type DamlDataType =
  | { kind: "record"; name: string; params: string[]; fields: DamlField[] }
  | { kind: "variant"; name: string; params: string[]; constructors: DamlField[] }
  | { kind: "enum"; name: string; constructors: string[] };

// Which fields of the template's record an expression reads, such as its signatories. Read from the
// compiled expression, so it is reported only when every party it reads comes from fields.
export type DamlPartyFields = { readable: true; fields: string[] } | { readable: false; reason: string };

export interface DamlChoice {
  name: string;
  // A consuming choice archives the contract it is exercised on.
  consuming: boolean;
  // Usually a record named after the choice, in the template's module.
  argument: DamlType;
  result: DamlType;
}

export interface DamlTemplate {
  // The template's name. Its contract arguments are the record of the same name in the same module.
  name: string;
  // The fields of that record, in order. Null when the module has no such record, which a valid
  // package never does.
  fields: DamlField[] | null;
  signatories: DamlPartyFields;
  observers: DamlPartyFields;
  // The contract key's type, or null for a template without a key.
  key: DamlType | null;
  choices: DamlChoice[];
  // Interfaces the template implements.
  implements: DamlTypeName[];
}

export interface DamlInterface {
  name: string;
  // The type of the interface's view.
  view: DamlType;
  choices: DamlChoice[];
  // Interfaces this one requires.
  requires: DamlTypeName[];
}

export interface DamlModule {
  // Dotted module name.
  name: string;
  templates: DamlTemplate[];
  interfaces: DamlInterface[];
  dataTypes: DamlDataType[];
}

// Something the reader could not decode, and where.
export interface DamlProblem {
  // Such as "Splice.Util:Foo, field bar".
  where: string;
  message: string;
}

export interface DamlPackage {
  // The archive's hash, which is the package id.
  packageId: string;
  // From the package metadata.
  name: string | null;
  version: string | null;
  // The Daml-LF version, such as "2.1".
  lfVersion: string;
  // The package this one upgrades, when the metadata names one.
  upgrades: string | null;
  modules: DamlModule[];
  // Empty when everything in the package decoded.
  problems: DamlProblem[];
}

// One .dalf file of a DAR.
export type DamlArchive =
  | { status: "decoded"; dalf: string; package: DamlPackage }
  // A Daml-LF version the reader does not decode, such as Daml-LF 1. The package id is still known.
  | { status: "unsupported"; dalf: string; packageId: string; lfVersion: string; reason: string }
  // Not readable at all: a damaged archive, or a hash that does not match its payload.
  | { status: "failed"; dalf: string; packageId: string | null; reason: string };

// What a DAR holds, from its manifest and its archives.
export interface DarContents {
  // From META-INF/MANIFEST.MF. Null when the manifest does not say.
  name: string | null;
  sdkVersion: string | null;
  // The package id of the main archive, the one the manifest names in Main-Dalf.
  mainPackageId: string | null;
  // Every archive, the main one first.
  archives: DamlArchive[];
  // Problems with the DAR itself, such as a manifest that names a file the archive lacks.
  problems: string[];
}
