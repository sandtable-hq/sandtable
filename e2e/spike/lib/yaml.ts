// A small YAML writer. We only write YAML, never parse it (PLAN.md section 11).
// It exists because Compose's `!override` is a YAML tag with no JSON form.

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue } | Tagged;

// A value written with a YAML tag in front of it, for example `ports: !override [...]`.
export class Tagged {
  readonly tag: string;
  readonly value: YamlValue;
  constructor(tag: string, value: YamlValue) {
    this.tag = tag;
    this.value = value;
  }
}

export function override(value: YamlValue): Tagged {
  return new Tagged("!override", value);
}

function scalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
  // A JSON string is a valid YAML double-quoted string, including escapes for newlines.
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

function isScalar(value: YamlValue): value is string | number | boolean | null {
  return value === null || typeof value !== "object";
}

function isEmpty(value: YamlValue): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value instanceof Tagged || isScalar(value)) return false;
  return Object.keys(value).length === 0;
}

function emptyLiteral(value: YamlValue): string {
  return Array.isArray(value) ? "[]" : "{}";
}

function block(value: YamlValue, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (isScalar(value)) return [pad + scalar(value)];
  if (value instanceof Tagged) throw new Error("a tagged value must be a map entry");
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (isScalar(item)) return [`${pad}- ${scalar(item)}`];
      if (isEmpty(item)) return [`${pad}- ${emptyLiteral(item)}`];
      const lines = block(item, indent + 2);
      const first = lines[0] ?? "";
      return [`${pad}- ${first.trimStart()}`, ...lines.slice(1)];
    });
  }
  const lines: string[] = [];
  for (const [key, raw] of Object.entries(value)) {
    const tagged = raw instanceof Tagged ? raw : undefined;
    const inner = tagged ? tagged.value : raw;
    const prefix = `${pad}${JSON.stringify(key).replace(/^"([A-Za-z0-9_.-]+)"$/, "$1")}:${tagged ? ` ${tagged.tag}` : ""}`;
    if (isScalar(inner)) lines.push(`${prefix} ${scalar(inner)}`);
    else if (isEmpty(inner)) lines.push(`${prefix} ${emptyLiteral(inner)}`);
    else lines.push(prefix, ...block(inner, indent + 2));
  }
  return lines;
}

export function toYaml(value: YamlValue): string {
  return block(value, 0).join("\n") + "\n";
}
