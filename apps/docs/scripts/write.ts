// Small helpers for writing Markdown the site's renderer reads (src/markdown.ts).

/** Text with Markdown's special characters escaped, so it reads as written. */
export function text(value: string): string {
  return value.replace(/[\\`*_[\]]/g, (char) => `\\${char}`);
}

/** Inline code, with a fence long enough for backticks inside it. */
export function code(value: string): string {
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return longest === 0 ? `${fence}${value}${fence}` : `${fence} ${value} ${fence}`;
}

// A cell of a pipe table: one line, with pipes escaped.
function cell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

/** A pipe table. Cells are Markdown already: escape plain text with `text` first. */
export function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [`| ${head.map(cell).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
  for (const row of rows) lines.push(`| ${row.map(cell).join(" | ")} |`);
  return lines.join("\n");
}

/** A sentence that ends with a full stop. */
export function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** A fenced code block. */
export function fence(lang: string, body: string): string {
  const longest = Math.max(2, ...[...body.matchAll(/^`{3,}/gm)].map((match) => match[0].length));
  const marker = "`".repeat(longest + 1);
  return `${marker}${lang}\n${body}\n${marker}`;
}

/** Joins blocks of a page with blank lines and ends it with a newline. */
export function page(blocks: readonly (string | null)[]): string {
  return `${blocks.filter((block): block is string => block !== null && block !== "").join("\n\n")}\n`;
}
