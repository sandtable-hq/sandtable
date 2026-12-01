// Sandtable.json reference: every field of the spec, from the JSON Schema the model emits from
// its zod schema (specJsonSchema in packages/model), with the words in SPEC_FIELD_DESCRIPTIONS. A
// field without a description, or a description of a field that no longer exists, stops the
// generator.

import {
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
  specJsonSchema,
} from "@sandtable/model";
import { slugify } from "@sandtable/markdown";
import { SPEC_FIELD_DESCRIPTIONS } from "./descriptions.ts";
import type { Generator } from "./generators.ts";
import { code, page, sentence, table, text } from "./write.ts";

export const SPEC_REFERENCE_PATH = "docs/site/reference/spec-fields.md";

interface Schema {
  type?: string;
  const?: unknown;
  pattern?: string;
  minLength?: number;
  minItems?: number;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
}

// The model's naming rules, by the pattern the schema carries.
const RULES: ReadonlyMap<string, string> = new Map([
  [NETWORK_NAME.source, NETWORK_NAME_RULE],
  [UNIT_ID.source, UNIT_ID_RULE],
  [PARTY_ALIAS.source, PARTY_ALIAS_RULE],
  [USER_ID.source, USER_ID_RULE],
  [SHA256_HEX.source, SHA256_RULE],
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

  describe(path: string): string {
    this.visited.add(path);
    const description = SPEC_FIELD_DESCRIPTIONS[path];
    if (description === undefined) {
      this.problems.push(`the spec field ${path} has no description: add one to SPEC_FIELD_DESCRIPTIONS in apps/docs/scripts/descriptions.ts`);
      return "";
    }
    return sentence(description);
  }

  // Where a field's own section is, as a link, or null when it has none.
  anchorOf(title: string): string {
    return `#${slugify(title.replace(/`/g, ""))}`;
  }

  // The words in the Type column, and the section that details the field, if any.
  typeOf(path: string, schema: Schema): string {
    if (schema.const !== undefined) return code(JSON.stringify(schema.const));
    if (schema.oneOf !== undefined || schema.anyOf !== undefined) return `one of its forms, see [${code(path)}](${this.anchorOf(code(path))})`;
    switch (schema.type) {
      case "string":
        return "string";
      case "integer":
        return "integer";
      case "number":
        return "number";
      case "boolean":
        return "boolean";
      case "object":
        return `object, see [${code(path)}](${this.anchorOf(code(path))})`;
      case "array": {
        const items = schema.items ?? {};
        const least = schema.minItems !== undefined && schema.minItems > 0 ? `, at least ${schema.minItems}` : "";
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

// The field only this form has, which names it; "path" for a form that is a string.
function formName(variant: Schema, variants: readonly Schema[]): string {
  if (variant.type === "string") return "path";
  const others = variants.filter((other) => other !== variant);
  const own = Object.keys(variant.properties ?? {}).find((name) => others.every((other) => other.properties?.[name] === undefined));
  if (own === undefined) throw new Error(`a form of the spec has no field of its own to name it by: ${JSON.stringify(variant)}`);
  return own;
}

export function specReferencePage(): string {
  const schema = specJsonSchema() as Schema;
  const walker = new Walker();
  walker.object("", schema, "Top level", 2, null);
  const stale = Object.keys(SPEC_FIELD_DESCRIPTIONS).filter((path) => !walker.visited.has(path));
  for (const path of stale)
    walker.problems.push(`SPEC_FIELD_DESCRIPTIONS describes ${path}, which is not a field of the spec: remove it from apps/docs/scripts/descriptions.ts`);
  if (walker.problems.length > 0) throw new Error(walker.problems.join("\n"));

  return page([
    "# sandtable.json fields",
    `Every field of the spec, the file that describes a network. This page is generated from the spec's schema in ${code("packages/model/src/spec.ts")}. [The spec](../concepts/spec.md) explains how Sandtable uses the file, and the rules that span several fields, such as "exactly one sv unit", which the schema alone does not express.`,
    `The spec is strict: a field that is not listed here is an error. Editors can check the file against ${code("packages/model/schema/sandtable-spec-v1.json")}, the same schema as JSON Schema. Point your editor at it by file name rather than adding a ${code("$schema")} field to the spec.`,
    ...walker.sections.flatMap((section) => [
      `${"#".repeat(section.level)} ${section.title}`,
      section.intro,
      section.rows.length === 0 ? null : table(section.head, section.rows),
    ]),
  ]);
}

export const specReference: Generator = {
  name: "spec-reference",
  async generate() {
    return [{ path: SPEC_REFERENCE_PATH, content: specReferencePage() }];
  },
};
