// A small YAML writer. Sandtable only writes YAML, never parses it (PLAN.md section 11). It
// exists because Compose's `!override` is a YAML tag, which has no JSON form (PLAN.md section 6.3).

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue } | Tagged;

// A value written with a YAML tag in front of it, for example `ports: !override [...]`. Only a map
// entry's value can carry a tag.
export class Tagged {
  readonly tag: string;
  readonly value: YamlValue;
  constructor(tag: string, value: YamlValue) {
    if (!/^![A-Za-z][A-Za-z0-9_-]*$/.test(tag)) throw new Error(`not a YAML tag: ${tag}`);
    this.tag = tag;
    this.value = value;
  }
}

// Replaces the list or map from earlier files instead of merging with it.
export function override(value: YamlValue): Tagged {
  return new Tagged("!override", value);
}

function isScalar(value: YamlValue): value is string | number | boolean | null {
  return value === null || typeof value !== "object";
}

function scalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
  // A JSON string is a valid YAML double-quoted string, escapes included.
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`cannot write ${value} as YAML`);
  return String(value);
}

// Words YAML 1.1 reads as booleans or null, and anything that looks like a number, are quoted when
// used as keys, so a key always stays a string.
const SPECIAL_WORD = /^(?:true|false|yes|no|on|off|y|n|null|~)$/i;
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function key(name: string): string {
  return PLAIN_KEY.test(name) && !SPECIAL_WORD.test(name) ? name : JSON.stringify(name);
}

function isEmpty(value: YamlValue): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value instanceof Tagged || isScalar(value)) return false;
  return Object.keys(value).length === 0;
}

function block(value: YamlValue, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (value instanceof Tagged) throw new Error("a tagged value must be the value of a map entry");
  if (isScalar(value)) return [pad + scalar(value)];
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (item instanceof Tagged) throw new Error("a tagged value must be the value of a map entry");
      if (isScalar(item)) return [`${pad}- ${scalar(item)}`];
      if (isEmpty(item)) return [`${pad}- ${Array.isArray(item) ? "[]" : "{}"}`];
      const lines = block(item, indent + 2);
      return [`${pad}- ${(lines[0] ?? "").trimStart()}`, ...lines.slice(1)];
    });
  }
  const lines: string[] = [];
  for (const [name, raw] of Object.entries(value)) {
    const tag = raw instanceof Tagged ? ` ${raw.tag}` : "";
    const inner = raw instanceof Tagged ? raw.value : raw;
    if (inner instanceof Tagged) throw new Error("a value can carry one tag");
    const prefix = `${pad}${key(name)}:${tag}`;
    if (isScalar(inner)) lines.push(`${prefix} ${scalar(inner)}`);
    else if (isEmpty(inner)) lines.push(`${prefix} ${Array.isArray(inner) ? "[]" : "{}"}`);
    else lines.push(prefix, ...block(inner, indent + 2));
  }
  return lines;
}

export function toYaml(value: YamlValue): string {
  return block(value, 0).join("\n") + "\n";
}
