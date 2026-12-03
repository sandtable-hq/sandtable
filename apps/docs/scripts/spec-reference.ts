// The spec references: every field of sandtable.json, the network spec at sandtable/v2, of an app
// spec, sandtable.app.json, and of a workflow spec, each from the JSON Schema the model emits from
// its zod schema (packages/model schema.ts), with the words in NETWORK_FIELD_DESCRIPTIONS,
// APP_FIELD_DESCRIPTIONS, and WORKFLOW_FIELD_DESCRIPTIONS, and for the fields the first two share,
// such as a seed party's, in SHARED_FIELD_DESCRIPTIONS. A field without a description, or a
// description no field takes, stops the generator.

import {
  CHOICE_NAME,
  CHOICE_NAME_RULE,
  DAML_REF,
  DAML_REF_RULE,
  FIELD_PATH,
  FIELD_PATH_RULE,
  WORKFLOW_NAME,
  WORKFLOW_NAME_RULE,
  workflowFileJsonSchema,
  NETWORK_NAME,
  NETWORK_NAME_RULE,
  PARTY_ALIAS,
  PARTY_ALIAS_RULE,
  SHA256_HEX,
  SHA256_RULE,
  UNIT_ID,
  UNIT_ID_RULE,
  USER_ID,
  USER_ID_RULE,
  appFileJsonSchema,
  networkFileJsonSchema,
} from "@sandtable/model";
import { slugify } from "@sandtable/markdown";
import { APP_FIELD_DESCRIPTIONS, NETWORK_FIELD_DESCRIPTIONS, SHARED_FIELD_DESCRIPTIONS, WORKFLOW_FIELD_DESCRIPTIONS } from "./descriptions.ts";
import type { Generator } from "./generators.ts";
import { code, page, sentence, table, text } from "./write.ts";

export const SPEC_REFERENCE_PATH = "docs/site/reference/spec-fields.md";
export const APP_REFERENCE_PATH = "docs/site/reference/app-spec-fields.md";
export const WORKFLOW_REFERENCE_PATH = "docs/site/reference/workflow-spec-fields.md";

interface Schema {
  // A list for a value of several scalar types, such as a condition's value.
  type?: string | string[];
  const?: unknown;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  minItems?: number;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
  enum?: unknown[];
  // A map, such as a party's other hosts: what its keys and values are.
  propertyNames?: Schema;
  additionalProperties?: Schema | boolean;
}

// The model's naming rules, by the pattern the schema carries.
const RULES: ReadonlyMap<string, string> = new Map([
  [NETWORK_NAME.source, NETWORK_NAME_RULE],
  [UNIT_ID.source, UNIT_ID_RULE],
  [PARTY_ALIAS.source, PARTY_ALIAS_RULE],
  [USER_ID.source, USER_ID_RULE],
  [SHA256_HEX.source, SHA256_RULE],
  [WORKFLOW_NAME.source, WORKFLOW_NAME_RULE],
  [DAML_REF.source, DAML_REF_RULE],
  [CHOICE_NAME.source, CHOICE_NAME_RULE],
  [FIELD_PATH.source, FIELD_PATH_RULE],
]);

interface Section {
  level: 2 | 3;
  // The heading, as Markdown.
  title: string;
  intro: string | null;
  head: string[];
  rows: string[][];
}

class Walker {
  readonly sections: Section[] = [];
  readonly visited = new Set<string>();
  readonly problems: string[] = [];
  readonly #own: Readonly<Record<string, string>>;
  readonly #ownName: string;
  readonly #shared: Readonly<Record<string, string>>;

  // `own` describes this document's fields; `shared`, those the network spec and app specs share.
  constructor(own: Readonly<Record<string, string>>, ownName: string, shared: Readonly<Record<string, string>> = {}) {
    this.#own = own;
    this.#ownName = ownName;
    this.#shared = shared;
  }

  describe(path: string): string {
    this.visited.add(path);
    const description = this.#own[path] ?? this.#shared[path];
    if (description === undefined) {
      this.problems.push(`the field ${path} has no description: add one to ${this.#ownName} in apps/docs/scripts/descriptions.ts`);
      return "";
    }
    return sentence(description);
  }

  // The descriptions in its own map that no field took.
  stale(): string[] {
    return Object.keys(this.#own).filter((path) => !this.visited.has(path));
  }

  // Where a field's own section is, as a link, or null when it has none.
  anchorOf(title: string): string {
    return `#${slugify(title.replace(/`/g, ""))}`;
  }

  // The words in the Type column, and the section that details the field, if any.
  typeOf(path: string, schema: Schema): string {
    if (schema.const !== undefined) return code(JSON.stringify(schema.const));
    if (Array.isArray(schema.type)) return listWords(schema.type);
    if (schema.oneOf !== undefined || schema.anyOf !== undefined) return `one of its forms, see [${code(path)}](${this.anchorOf(code(path))})`;
    switch (schema.type) {
      case "string":
        return schema.enum === undefined ? "string" : `one of ${schema.enum.map((value) => code(String(value))).join(", ")}`;
      case "integer":
        return "integer";
      case "number":
        return "number";
      case "boolean":
        return "boolean";
      case "object": {
        // A map has no fields of its own to detail: say what its keys and values are.
        const values = schema.additionalProperties;
        if (schema.properties === undefined && typeof values === "object") {
          const keys = schema.propertyNames?.pattern === UNIT_ID.source ? "a unit id" : "a name";
          return `object: each key ${keys}, each value ${this.typeOf(`${path}.*`, values)}`;
        }
        return `object, see [${code(path)}](${this.anchorOf(code(path))})`;
      }
      case "array": {
        const items = schema.items ?? {};
        const least =
          (schema.minItems !== undefined && schema.minItems > 0 ? `, at least ${schema.minItems}` : "") +
          (schema.maxItems !== undefined ? `, at most ${schema.maxItems}` : "");
        if (Array.isArray(items.type)) return `list of ${listWords(items.type)} values${least}`;
        if (items.type === "object" || items.oneOf !== undefined || items.anyOf !== undefined) {
          const title = code(`${path}[]`);
          return `list${least}, see [${title}](${this.anchorOf(title)})`;
        }
        return `list of ${this.typeOf(`${path}[]`, items)}s${least}`;
      }
      default:
        return "any";
    }
  }

  // A field's format, from its pattern and limits, as a sentence in Markdown, or "".
  formatOf(schema: Schema): string {
    const target = schema.type === "array" ? (schema.items ?? {}) : schema;
    if (target.pattern !== undefined) {
      const rule = RULES.get(target.pattern);
      return rule === undefined ? `Format: matches ${code(target.pattern)}.` : `Format: ${text(sentence(rule))}`;
    }
    if (target.type === "string" && target.minLength === 1 && target.maxLength !== undefined) return `Not empty, at most ${target.maxLength} characters.`;
    if (target.type === "string" && target.minLength === 1) return "Not empty.";
    return "";
  }

  row(path: string, name: string, schema: Schema, required: boolean): string[] {
    const description = [this.describe(path), this.formatOf(schema)].filter((part) => part !== "").join(" ");
    const fallback = schema.default === undefined ? "" : code(JSON.stringify(schema.default));
    return [code(name), this.typeOf(path, schema), required ? "yes" : "no", fallback, description];
  }

  // A table of an object's fields, then a section for each field that is an object or a list of them.
  object(path: string, schema: Schema, title: string, level: 2 | 3, intro: string | null): void {
    const properties = Object.entries(schema.properties ?? {});
    const required = new Set(schema.required ?? []);
    const prefix = path === "" ? "" : `${path}.`;
    this.sections.push({
      level,
      title,
      intro,
      head: ["Field", "Type", "Required", "Default", "Description"],
      rows: properties.map(([name, field]) => this.row(`${prefix}${name}`, name, field, required.has(name))),
    });
    for (const [name, field] of properties) this.nested(`${prefix}${name}`, field);
  }

  // A field with more than one form, such as a DAR named by path or by URL: a section for each form,
  // named by the field only it has. A form that is a string is named "path".
  // `title` is the section's: `seed.dars[]` for the entries of a list, whose forms are keyed
  // `seed.dars[path]` and `seed.dars[url]`, as a unit's are `units[sv]`.
  forms(path: string, variants: readonly Schema[], intro: string, title = path): void {
    this.sections.push({ level: 2, title: code(title), intro, head: [], rows: [] });
    for (const variant of variants) {
      const name = formName(variant, variants);
      const key = `${path}[${name}]`;
      if (variant.type === "object") {
        this.object(key, variant, `By ${code(name)}`, 3, this.describe(key));
        continue;
      }
      const description = [this.describe(key), this.formatOf(variant)].filter((part) => part !== "").join(" ");
      this.sections.push({ level: 3, title: `By ${code(name)}`, intro: `A ${this.typeOf(key, variant)}. ${description}`, head: [], rows: [] });
    }
  }

  nested(path: string, schema: Schema): void {
    if (schema.type === "object" && schema.properties !== undefined) {
      this.object(path, schema, code(path), 2, null);
      return;
    }
    if (schema.anyOf !== undefined) {
      this.forms(path, schema.anyOf, "One of these forms.");
      return;
    }
    if (schema.type !== "array" || schema.items === undefined) return;
    const items = schema.items;
    const title = code(`${path}[]`);
    if (items.oneOf !== undefined) {
      // Variants told apart by a constant field, such as a unit's kind.
      this.sections.push({ level: 2, title, intro: "Each entry has one of these forms, told apart by its `kind`.", head: [], rows: [] });
      for (const variant of items.oneOf) {
        const kind = Object.values(variant.properties ?? {}).find((field) => field.const !== undefined)?.const;
        const key = `${path}[${String(kind)}]`;
        this.object(key, variant, `${code(String(kind))} unit`, 3, this.describe(key));
      }
      return;
    }
    if (items.anyOf !== undefined && !items.anyOf.every((variant) => Object.keys(variant.properties ?? {}).length === 1)) {
      // Variants with fields of their own, such as a DAR by path or by URL.
      this.forms(path, items.anyOf, "Each entry has one of these forms.", `${path}[]`);
      return;
    }
    if (items.anyOf !== undefined) {
      // Variants that are objects with one field each, such as a user's rights.
      this.sections.push({
        level: 2,
        title,
        intro: "Each entry is an object with exactly one of these fields.",
        head: ["Form", "Value", "Description"],
        rows: items.anyOf.flatMap((variant) =>
          Object.entries(variant.properties ?? {}).map(([name, field]) => {
            const description = [this.describe(`${path}[].${name}`), this.formatOf(field)].filter((part) => part !== "").join(" ");
            return [code(name), field.const !== undefined ? code(JSON.stringify(field.const)) : `${field.type ?? "any"}, a party alias`, description];
          }),
        ),
      });
      return;
    }
    if (items.type === "object") this.object(`${path}[]`, items, title, 2, null);
  }
}

// "string, number, boolean, or null".
function listWords(types: readonly string[]): string {
  return types.length < 2 ? (types[0] ?? "any") : `${types.slice(0, -1).join(", ")}, or ${types[types.length - 1]}`;
}

// The field only this form has, which names it; "path" for a form that is a string.
function formName(variant: Schema, variants: readonly Schema[]): string {
  if (variant.type === "string") return "path";
  const others = variants.filter((other) => other !== variant);
  const own = Object.keys(variant.properties ?? {}).find((name) => others.every((other) => other.properties?.[name] === undefined));
  if (own === undefined) throw new Error(`a form of the spec has no field of its own to name it by: ${JSON.stringify(variant)}`);
  return own;
}

function walk(schema: Schema, own: Readonly<Record<string, string>>, ownName: string): Walker {
  const walker = new Walker(own, ownName, SHARED_FIELD_DESCRIPTIONS);
  walker.object("", schema, "Top level", 2, null);
  for (const path of walker.stale())
    walker.problems.push(`${ownName} describes ${path}, which is not a field of the file: remove it from apps/docs/scripts/descriptions.ts`);
  return walker;
}

function sectionsOf(walker: Walker): (string | null)[] {
  return walker.sections.flatMap((section) => [
    `${"#".repeat(section.level)} ${section.title}`,
    section.intro,
    section.rows.length === 0 ? null : table(section.head, section.rows),
  ]);
}

// Both files, walked once: a shared description no field of either takes is stale too.
function walked(): { network: Walker; app: Walker } {
  const network = walk(networkFileJsonSchema() as Schema, NETWORK_FIELD_DESCRIPTIONS, "NETWORK_FIELD_DESCRIPTIONS");
  const app = walk(appFileJsonSchema() as Schema, APP_FIELD_DESCRIPTIONS, "APP_FIELD_DESCRIPTIONS");
  const problems = [...network.problems, ...app.problems];
  for (const path of Object.keys(SHARED_FIELD_DESCRIPTIONS))
    if (!network.visited.has(path) && !app.visited.has(path))
      problems.push(`SHARED_FIELD_DESCRIPTIONS describes ${path}, which no file has: remove it from apps/docs/scripts/descriptions.ts`);
  if (problems.length > 0) throw new Error([...new Set(problems)].join("\n"));
  return { network, app };
}

export function specReferencePage(): string {
  return page([
    "# sandtable.json fields",
    `Every field of ${code("sandtable.json")} at ${code("sandtable/v2")}, the network spec: the one synchronizer, the [app specs](app-spec-fields.md) the network is composed of, and the validators that belong to no app, with what they seed. This page is generated from the schema in ${code("packages/model/src/spec-v2.ts")}. [The spec](../concepts/spec.md) explains how Sandtable uses the files, and the rules that span them, such as "names are unique", which the schema alone does not express.`,
    `The file is strict: a field that is not listed here is an error. Editors can check it against ${code("packages/model/schema/sandtable-network-v2.json")}. Point your editor at it by file name rather than adding a ${code("$schema")} field to the file.`,
    ...sectionsOf(walked().network),
  ]);
}

export function appReferencePage(): string {
  return page([
    "# App spec fields",
    `Every field of an app spec, ${code("sandtable.app.json")} at ${code("sandtable-app/v1")}: an app's validators, and the parties, users, and DARs it declares on them. [${code("sandtable.json")}](spec-fields.md) lists it by path or by URL. This page is generated from the schema in ${code("packages/model/src/spec-v2.ts")}. [The spec](../concepts/spec.md#a-network-composed-of-apps) explains the rules across the files.`,
    `The file is strict: a field that is not listed here is an error. Editors can check it against ${code("packages/model/schema/sandtable-app-v1.json")}.`,
    ...sectionsOf(walked().app),
  ]);
}

export function workflowReferencePage(): string {
  const walker = new Walker(WORKFLOW_FIELD_DESCRIPTIONS, "WORKFLOW_FIELD_DESCRIPTIONS");
  walker.object("", workflowFileJsonSchema() as Schema, "Top level", 2, null);
  for (const path of walker.stale())
    walker.problems.push(`WORKFLOW_FIELD_DESCRIPTIONS describes ${path}, which is not a field of the file: remove it from apps/docs/scripts/descriptions.ts`);
  if (walker.problems.length > 0) throw new Error([...new Set(walker.problems)].join("\n"));
  return page([
    "# Workflow spec fields",
    `Every field of a workflow spec at ${code("sandtable-workflow/v1")}: one workflow's roles, its steps with who acts and who is expected to see each, its legs and outcomes, and the fields its runs share. An [app spec](app-spec-fields.md#workflows) lists it by path. This page is generated from the schema in ${code("packages/model/src/workflow.ts")}. [Workflow specs](../apps/workflows.md) explains how to write one, with an example, and the rules across fields that the schema alone does not express.`,
    `The file is strict: a field that is not listed here is an error. Editors and agents can check it against ${code("packages/model/schema/sandtable-workflow-v1.json")}, and ${code("sandtable workflows check")} checks every spec a network lists, names included.`,
    ...sectionsOf(walker),
  ]);
}

export const specReference: Generator = {
  name: "spec-reference",
  async generate() {
    return [
      { path: SPEC_REFERENCE_PATH, content: specReferencePage() },
      { path: APP_REFERENCE_PATH, content: appReferencePage() },
      { path: WORKFLOW_REFERENCE_PATH, content: workflowReferencePage() },
    ];
  },
};
