// Daml-LF 2 packages built by hand: interning, every type form, data types, templates, interfaces,
// and what is marked when something cannot be resolved. Signatories are read from expressions
// encoded field by field with the numbers of daml_lf2.proto.

import assert from "node:assert/strict";
import test from "node:test";
import type { DamlType } from "@sandtable/model";
import { describeLf2Package, type PartyReader } from "./lf2.ts";
import { createPartyReader } from "./parties.ts";
import { ProtoDecoder, type DecodedMessage } from "./protobuf.ts";
import { loadDamlLfSchema } from "./schema.ts";
import { protoFixtureDir } from "./testing/fixtures.ts";
import { concat, pb } from "./testing/wire.ts";

const PKG = "a".repeat(64);
const DEP = "b".repeat(64);
const noParties: PartyReader = { partyFields: () => ({ readable: false, reason: "not read in this test" }) };

const STRINGS = ["Main", "T", "owner", "amount", "tags", "Foo", "a", "n", "x", "y", "Bar", "B1", "B2", "Color", "Red", "Green", "demo", "1.0.0"];
// The index of an interned string.
function S(value: string): number {
  const index = STRINGS.indexOf(value);
  if (index === -1) throw new Error(`${value} is not interned in this test`);
  return index;
}
const DOTTED = [[S("Main")], [S("T")], [S("Foo")], [S("Bar")], [S("Color")], [S("Main"), S("T")]];
const D = { Main: 0, T: 1, Foo: 2, Bar: 3, Color: 4 };

const builtin = (code: number, args: DecodedMessage[] = []): DecodedMessage => ({ Sum: "builtin", builtin: { builtin: code, args } });
const self = { Sum: "self_package_id", self_package_id: {} };
const tycon = (name: number, packageId: DecodedMessage = self): DecodedMessage => ({
  module: { package_id: packageId, module_name_interned_dname: D.Main },
  name_interned_dname: name,
});
const con = (name: number, args: DecodedMessage[] = []): DecodedMessage => ({ Sum: "con", con: { tycon: tycon(name), args } });
const field = (name: string, type: DecodedMessage): DecodedMessage => ({ field_interned_str: S(name), type });
const interned = (index: number): DecodedMessage => ({ Sum: "interned_type", interned_type: index });

function basePackage(module: DecodedMessage, extra: DecodedMessage = {}): DecodedMessage {
  return {
    interned_strings: STRINGS,
    interned_dotted_names: DOTTED.map((segments) => ({ segments_interned_str: segments })),
    // 0: Party. 1: Numeric 10. 2: List Party, through interned type 0.
    interned_types: [builtin(6), builtin(5, [{ Sum: "nat", nat: 10n }]), builtin(10, [interned(0)])],
    metadata: { name_interned_str: S("demo"), version_interned_str: S("1.0.0") },
    package_imports: { imported_packages: [DEP] },
    modules: [{ name_interned_dname: D.Main, ...module }],
    ...extra,
  };
}

test("data types: records, variants, enums, type parameters, and every serializable type form", () => {
  const described = describeLf2Package({
    packageId: PKG,
    lfVersion: "2.1",
    parties: noParties,
    pkg: basePackage({
      data_types: [
        {
          name_interned_dname: D.T,
          serializable: true,
          DataCons: "record",
          record: {
            fields: [
              field("owner", interned(0)),
              field("amount", interned(1)),
              // Daml-LF 2.dev's type application: List applied to Text.
              field("tags", { Sum: "tapp", tapp: { lhs: builtin(10), rhs: builtin(7) } }),
              field("x", builtin(11, [builtin(6), builtin(9, [builtin(8, [con(D.T)])])])),
              field("y", builtin(19, [interned(2)])),
            ],
          },
        },
        {
          name_interned_dname: D.Foo,
          serializable: true,
          params: [{ var_interned_str: S("a") }, { var_interned_str: S("n") }],
          DataCons: "record",
          record: {
            fields: [
              field("x", { Sum: "var", var: { var_interned_str: S("a") } }),
              field("y", builtin(5, [{ Sum: "var", var: { var_interned_str: S("n") } }])),
            ],
          },
        },
        {
          name_interned_dname: D.Bar,
          serializable: true,
          DataCons: "variant",
          variant: { fields: [field("B1", builtin(0)), field("B2", con(D.Foo, [builtin(2), { Sum: "nat", nat: 5n }]))] },
        },
        { name_interned_dname: D.Color, serializable: true, DataCons: "enum", enum: { constructors_interned_str: [S("Red"), S("Green")] } },
        // Not serializable, like a type class dictionary: left out.
        { name_interned_dname: D.Main, serializable: false, DataCons: "record", record: { fields: [] } },
      ],
    }),
  });
  assert.equal(described.name, "demo");
  assert.equal(described.version, "1.0.0");
  assert.deepEqual(described.problems, []);
  const [mod] = described.modules;
  assert.equal(mod?.name, "Main");
  const party: DamlType = { kind: "party" };
  assert.deepEqual(mod?.dataTypes, [
    {
      kind: "record",
      name: "T",
      params: [],
      fields: [
        { name: "owner", type: party },
        { name: "amount", type: { kind: "numeric", scale: { kind: "nat", value: 10 } } },
        { name: "tags", type: { kind: "list", of: { kind: "text" } } },
        {
          name: "x",
          type: {
            kind: "genMap",
            key: party,
            value: { kind: "optional", of: { kind: "contractId", of: { kind: "con", name: { packageId: PKG, module: "Main", name: "T" }, args: [] } } },
          },
        },
        { name: "y", type: { kind: "textMap", of: { kind: "list", of: party } } },
      ],
    },
    {
      kind: "record",
      name: "Foo",
      params: ["a", "n"],
      fields: [
        { name: "x", type: { kind: "var", name: "a" } },
        { name: "y", type: { kind: "numeric", scale: { kind: "var", name: "n" } } },
      ],
    },
    {
      kind: "variant",
      name: "Bar",
      params: [],
      constructors: [
        { name: "B1", type: { kind: "unit" } },
        { name: "B2", type: { kind: "con", name: { packageId: PKG, module: "Main", name: "Foo" }, args: [{ kind: "int64" }, { kind: "nat", value: 5 }] } },
      ],
    },
    { kind: "enum", name: "Color", constructors: ["Red", "Green"] },
  ]);
});

test("what cannot be resolved is marked unsupported and listed as a problem, never guessed", () => {
  const described = describeLf2Package({
    packageId: PKG,
    lfVersion: "2.1",
    parties: noParties,
    pkg: basePackage(
      {
        data_types: [
          {
            name_interned_dname: D.T,
            serializable: true,
            DataCons: "record",
            record: {
              fields: [
                field("owner", { Sum: "syn", syn: {} }),
                field("amount", interned(99)),
                field("tags", builtin(10)),
                field("x", builtin(16, [builtin(6), builtin(6)])),
                field("y", { Sum: "con", con: { tycon: tycon(D.T, { Sum: "package_import_id", package_import_id: 3 }) } }),
              ],
            },
          },
        ],
      },
      { metadata: undefined },
    ),
  });
  const fields = described.modules[0]?.dataTypes[0];
  assert.equal(fields?.kind, "record");
  const kinds = fields?.kind === "record" ? fields.fields.map((f) => [f.name, f.type.kind === "unsupported" ? f.type.reason : f.type.kind]) : [];
  assert.deepEqual(kinds, [
    ["owner", "a type synonym, which serializable types do not use"],
    ["amount", "interned type 99 does not exist (the package has 3)"],
    ["tags", "LIST takes 1 type argument, not 0"],
    ["x", "ARROW, a builtin type that is not serializable"],
    ["y", "package import 3 does not exist"],
  ]);
  assert.equal(described.name, null);
  assert.deepEqual(
    described.problems.map((problem) => problem.where),
    ["package metadata", "Main:T, field owner", "Main:T, field amount", "Main:T, field tags", "Main:T, field x", "Main:T, field y"],
  );
});

test("templates: fields from their record, choices, keys, and implemented interfaces; interfaces with views and choices", () => {
  const described = describeLf2Package({
    packageId: PKG,
    lfVersion: "2.1",
    parties: noParties,
    pkg: basePackage({
      data_types: [{ name_interned_dname: D.T, serializable: true, DataCons: "record", record: { fields: [field("owner", interned(0))] } }],
      templates: [
        {
          tycon_interned_dname: D.T,
          choices: [
            { name_interned_str: S("B1"), consuming: true, arg_binder: { type: con(D.Foo) }, ret_type: builtin(0) },
            { name_interned_str: S("B2"), arg_binder: { type: con(D.Bar) }, ret_type: builtin(8, [con(D.T)]) },
          ],
          key: { type: interned(0) },
          implements: [{ interface: tycon(D.Color, { Sum: "package_import_id", package_import_id: 0 }) }],
        },
      ],
      interfaces: [
        {
          tycon_interned_dname: D.Color,
          view: con(D.Foo),
          choices: [{ name_interned_str: S("Red"), consuming: true, arg_binder: { type: con(D.Bar) }, ret_type: builtin(1) }],
          requires: [tycon(D.Bar, { Sum: "imported_package_id_interned_str", imported_package_id_interned_str: S("demo") })],
        },
      ],
    }),
  });
  assert.deepEqual(described.problems, []);
  const [template] = described.modules[0]?.templates ?? [];
  assert.equal(template?.name, "T");
  assert.deepEqual(template?.fields, [{ name: "owner", type: { kind: "party" } }]);
  assert.deepEqual(template?.key, { kind: "party" });
  assert.deepEqual(
    template?.choices.map((choice) => [choice.name, choice.consuming, choice.argument.kind === "con" ? choice.argument.name.name : null, choice.result.kind]),
    [
      ["B1", true, "Foo", "unit"],
      ["B2", false, "Bar", "contractId"],
    ],
  );
  assert.deepEqual(template?.implements, [{ packageId: DEP, module: "Main", name: "Color" }]);
  const [iface] = described.modules[0]?.interfaces ?? [];
  assert.equal(iface?.name, "Color");
  assert.deepEqual(
    iface?.choices.map((choice) => choice.name),
    ["Red"],
  );
  assert.deepEqual(iface?.requires, [{ packageId: "demo", module: "Main", name: "Bar" }]);
});

// Expressions, encoded with daml_lf2.proto's field numbers.
const expr = {
  selfModule: (): Uint8Array => pb.message(1, pb.message(1, pb.message(1)), pb.varint(2, D.Main)),
  // Expr.rec_proj (8): RecProj { tycon (1): Type.Con { tycon (1) }, field_interned_str (4), record (3) }
  recProj: (fieldName: string, record: Uint8Array): Uint8Array =>
    pb.message(8, pb.message(1, pb.message(1, expr.selfModule(), pb.varint(2, D.T))), pb.varint(4, S(fieldName)), pb.message(3, record)),
  variable: (name: string): Uint8Array => pb.varint(2, S(name)),
  // Expr.val (3): ValueId { module (1), name_interned_dname (2) }
  value: (name: number): Uint8Array => pb.message(3, expr.selfModule(), pb.varint(2, name)),
  // Expr.app (15): App { fun (1), args (2) }
  app: (fun: Uint8Array, ...args: Uint8Array[]): Uint8Array => pb.message(15, pb.message(1, fun), ...args.map((arg) => pb.message(2, arg))),
  builtin: (code: number): Uint8Array => pb.varint(4, code),
  interned: (index: number): Uint8Array => pb.varint(44, index),
};

test("signatories and observers: the template fields their expressions read, following values and interned expressions", async () => {
  const schema = await loadDamlLfSchema(await protoFixtureDir());
  const parties = createPartyReader(new ProtoDecoder(schema));
  const tFields = [field("owner", interned(0)), field("amount", interned(1)), field("tags", builtin(10, [interned(0)])), field("x", builtin(1))];
  const describe = (signatories: Uint8Array, observers: Uint8Array | undefined, extra: DecodedMessage = {}): ReturnType<typeof describeLf2Package> =>
    describeLf2Package({
      packageId: PKG,
      lfVersion: "2.1",
      parties,
      pkg: basePackage(
        {
          data_types: [{ name_interned_dname: D.T, serializable: true, DataCons: "record", record: { fields: tFields } }],
          templates: [{ tycon_interned_dname: D.T, signatories, ...(observers === undefined ? {} : { observers }) }],
          values: [
            // Main:Foo = \this -> [this.tags, this.x]: reads a party list and a bool.
            {
              name_with_type: { name_interned_dname: D.Foo },
              expr: concat(expr.app(expr.builtin(2), expr.recProj("tags", expr.variable("a")), expr.recProj("x", expr.variable("a")))),
            },
          ],
        },
        extra,
      ),
    });

  const direct = describe(expr.recProj("owner", expr.variable("a")), undefined).modules[0]?.templates[0];
  assert.deepEqual(direct?.signatories, { readable: true, fields: ["owner"] });
  assert.deepEqual(direct?.observers, { readable: true, fields: [] }, "no observers expression: none");

  const followed = describe(expr.app(expr.value(D.Foo), expr.variable("a")), expr.interned(0), {
    interned_exprs: [concat(expr.recProj("owner", expr.variable("a")))],
  }).modules[0]?.templates[0];
  assert.deepEqual(followed?.signatories, { readable: true, fields: ["tags"] }, "the bool field x is read but cannot hold a party");
  assert.deepEqual(followed?.observers, { readable: true, fields: ["owner"] });

  const unreadable = describe(expr.app(expr.builtin(28), expr.variable("a")), expr.value(D.Bar)).modules[0]?.templates[0];
  assert.deepEqual(unreadable?.signatories, { readable: false, reason: "it converts text to a party, so its parties do not all come from fields" });
  assert.deepEqual(unreadable?.observers, { readable: false, reason: "it refers to Main:Bar, which the package does not define" });
});
