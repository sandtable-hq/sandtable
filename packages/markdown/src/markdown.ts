// A small Markdown parser for the subset the docs site's pages and the examples' guides use. It turns
// text into a tree of blocks and inlines; React renders that tree (the UI kit's `Markdown`), which
// escapes every string. No HTML in a document is ever interpreted: a tag is text, and an HTML comment
// is dropped.
//
// Supported: ATX headings (# to ####) with GitHub-style anchors, paragraphs, **bold**, *italic* and
// _italic_, `inline code`, [links](target), ordered and unordered lists (nested by indentation),
// fenced code blocks with a language, pipe tables, blockquotes, callouts (a blockquote that starts
// with **Note**, **Tip**, **Warning**, or **Danger**), thematic breaks, and backslash escapes.
//
// Pure: no DOM, no Node. Runs in the browser and under node:test.

export type Inline =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export type Align = "left" | "center" | "right" | null;

export const CALLOUT_KINDS = ["note", "tip", "warning", "danger"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

export type Block =
  | { type: "heading"; level: 1 | 2 | 3 | 4; id: string; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; tight: boolean; items: Block[][] }
  | { type: "code"; lang: string; value: string }
  | { type: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  // A blockquote. With a kind, a callout whose label (such as "Note") is `title`.
  | { type: "quote"; kind: CalloutKind | null; title: string | null; children: Block[] }
  | { type: "rule" };

export interface Heading {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

export interface MarkdownDocument {
  // The text of the first level-1 heading, or "" when there is none.
  title: string;
  blocks: Block[];
  // Every heading in order, with its anchor.
  headings: Heading[];
}

// ---------------------------------------------------------------------------------------------
// Inlines

const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

// Schemes a link may use. Anything else with a scheme, such as javascript:, is not a link, unless the
// reader of a document allows it by name, as the guide panel allows `sandtable:`.
const SAFE_SCHEMES: readonly string[] = ["http:", "https:", "mailto:"];

export interface ParseOptions {
  /**
   * Further schemes a link may use, such as `["sandtable:"]`, each lowercase and ending in a colon.
   * The renderer decides what such a link does: it is never an href the browser follows by itself
   * unless the renderer makes it one.
   */
  schemes?: readonly string[];
}

/**
 * Whether a link target is safe to keep as a link: a relative path, an anchor, http, https, or
 * mailto, or one of `schemes`.
 */
export function isSafeHref(href: string, schemes: readonly string[] = []): boolean {
  // Control characters and whitespace can hide a scheme from a naive check.
  for (const char of href) {
    const code = char.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme === null) return true;
  const name = `${(scheme[1] ?? "").toLowerCase()}:`;
  return SAFE_SCHEMES.includes(name) || schemes.includes(name);
}

function isWhitespace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

function runLength(text: string, at: number, char: string): number {
  let end = at;
  while (text[end] === char) end++;
  return end - at;
}

// The index just past a code span that starts at `at`, or -1 when its backticks are never closed.
function codeSpanEnd(text: string, at: number): number {
  const length = runLength(text, at, "`");
  let search = at + length;
  for (;;) {
    const next = text.indexOf("`", search);
    if (next === -1) return -1;
    const closing = runLength(text, next, "`");
    if (closing === length) return next + closing;
    search = next + closing;
  }
}

// The index of the `]` that closes the bracket opened at `open`, skipping code spans and escapes.
function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "`") {
      const end = codeSpanEnd(text, index);
      if (end !== -1) {
        index = end - 1;
        continue;
      }
      index += runLength(text, index, "`") - 1;
      continue;
    }
    if (char === "[") depth++;
    else if (char === "]") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

// The link destination in `(…)` starting at `open`: its text and the index past `)`. Parentheses
// inside it must balance, as in CommonMark.
function linkDestination(text: string, open: number): { href: string; end: number } | null {
  if (text[open] !== "(") return null;
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")") {
      depth--;
      if (depth === 0) {
        const href = text.slice(open + 1, index).trim();
        if (/\s/.test(href)) return null;
        return { href: unescape(href), end: index + 1 };
      }
    }
  }
  return null;
}

function unescape(text: string): string {
  return text.replace(/\\(.)/g, (whole, char: string) => (PUNCTUATION.test(char) ? char : whole));
}

// Where the emphasis opened by `length` copies of `char` at `at` closes, or -1. A closer is not
// preceded by whitespace; for `_`, it is not followed by a letter or digit.
function emphasisCloser(text: string, at: number, char: string, length: number): number {
  for (let index = at + length; index < text.length; index++) {
    const current = text[index];
    if (current === "\\") {
      index++;
      continue;
    }
    if (current === "`") {
      const end = codeSpanEnd(text, index);
      if (end !== -1) index = end - 1;
      else index += runLength(text, index, "`") - 1;
      continue;
    }
    if (current === "[") {
      // A link's label is parsed on its own, so emphasis does not close inside it.
      const close = closingBracket(text, index);
      const destination = close === -1 ? null : linkDestination(text, close + 1);
      if (destination !== null) {
        index = destination.end - 1;
        continue;
      }
    }
    if (current !== char) continue;
    const run = runLength(text, index, char);
    if (run >= length && index > at + length && !isWhitespace(text[index - 1]) && (char !== "_" || !isWordChar(text[index + length]))) {
      // A run longer than the opener closes it with its last characters, so ***x*** reads as strong
      // emphasis around emphasis.
      return index + run - length;
    }
    index += run - 1;
  }
  return -1;
}

/** Parses the inline content of a paragraph, heading, list item, or table cell. `schemes` as in ParseOptions. */
export function parseInlines(text: string, schemes: readonly string[] = []): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer === "") return;
    const last = out.at(-1);
    if (last?.type === "text") last.value += buffer;
    else out.push({ type: "text", value: buffer });
    buffer = "";
  };
  const push = (node: Inline): void => {
    flush();
    if (node.type === "text") {
      buffer = node.value;
      flush();
    } else out.push(node);
  };

  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? "";
    const next = text[index + 1];

    if (char === "\\" && next !== undefined && PUNCTUATION.test(next)) {
      buffer += next;
      index++;
      continue;
    }

    if (char === "`") {
      const end = codeSpanEnd(text, index);
      const length = runLength(text, index, "`");
      if (end === -1) {
        buffer += "`".repeat(length);
        index += length - 1;
        continue;
      }
      let value = text.slice(index + length, end - length).replace(/\n/g, " ");
      if (value.length > 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "") value = value.slice(1, -1);
      push({ type: "code", value });
      index = end - 1;
      continue;
    }

    if (char === "[") {
      const close = closingBracket(text, index);
      const destination = close === -1 ? null : linkDestination(text, close + 1);
      if (close !== -1 && destination !== null) {
        const children = parseInlines(text.slice(index + 1, close), schemes);
        if (isSafeHref(destination.href, schemes)) push({ type: "link", href: destination.href, children });
        else for (const child of children) push(child);
        index = destination.end - 1;
        continue;
      }
    }

    if (char === "*" || char === "_") {
      const run = runLength(text, index, char);
      const length = run >= 2 ? 2 : 1;
      const opens = !isWhitespace(text[index + run]) && (char !== "_" || !isWordChar(text[index - 1]));
      if (opens) {
        const closer = emphasisCloser(text, index + run - length, char, length);
        if (closer !== -1) {
          buffer += char.repeat(run - length);
          const inner = text.slice(index + run, closer);
          push({ type: length === 2 ? "strong" : "em", children: parseInlines(inner, schemes) });
          index = closer + length - 1;
          continue;
        }
      }
      buffer += char.repeat(run);
      index += run - 1;
      continue;
    }

    buffer += char;
  }
  flush();
  return out;
}

/** The text of inlines, without markup. */
export function inlineText(inlines: readonly Inline[]): string {
  return inlines.map((node) => (node.type === "text" || node.type === "code" ? node.value : inlineText(node.children))).join("");
}

/** A heading's anchor, as GitHub makes it: lowercase, punctuation dropped, spaces as hyphens. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// ---------------------------------------------------------------------------------------------
// Blocks

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const RULE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^ {0,3}>/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const COMMENT_START = /^ {0,3}<!--/;

const CALLOUT_LABELS: Readonly<Record<string, CalloutKind>> = {
  note: "note",
  tip: "tip",
  warning: "warning",
  caution: "warning",
  important: "warning",
  danger: "danger",
};

function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim() === "";
}

// A closing fence: the opening fence's character, at least as many times, and nothing else.
function closesFence(line: string, opening: string): boolean {
  const trimmed = line.trim();
  return /^(`{3,}|~{3,})$/.test(trimmed) && trimmed[0] === opening[0] && trimmed.length >= opening.length;
}

interface ListMarker {
  indent: number;
  ordered: boolean;
  // The bullet character, or the delimiter of an ordered marker (`.` or `)`).
  bullet: string;
  start: number;
  // Columns from the line's start to the item's content.
  contentIndent: number;
  content: string;
}

function listMarker(line: string): ListMarker | null {
  const match = LIST_ITEM.exec(line);
  if (match === null) return null;
  const indent = (match[1] ?? "").length;
  const marker = match[2] ?? "";
  const spaces = (match[3] ?? "").length;
  const content = match[4] ?? "";
  // A marker with nothing after it starts an empty item only when followed by a space.
  if (match[3] === undefined && content === "") return null;
  const ordered = /\d/.test(marker);
  // Five or more spaces mean indented content: the content starts one space after the marker.
  const gap = spaces >= 5 || content === "" ? 1 : spaces;
  return {
    indent,
    ordered,
    bullet: ordered ? marker.slice(-1) : marker,
    start: ordered ? Number(marker.slice(0, -1)) : 1,
    contentIndent: indent + marker.length + gap,
    content: spaces >= 5 ? `${" ".repeat(spaces - 1)}${content}` : content,
  };
}

function leadingSpaces(line: string): number {
  return line.length - line.trimStart().length;
}

function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\\" && text[index + 1] === "|") {
      current += "|";
      index++;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function alignOf(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

// Whether a line starts a block that ends a paragraph.
function interruptsParagraph(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || COMMENT_START.test(line) || listMarker(line) !== null;
}

interface Context {
  ids: Map<string, number>;
  headings: Heading[];
  schemes: readonly string[];
}

function uniqueId(ctx: Context, text: string): string {
  const base = slugify(text) || "section";
  const seen = ctx.ids.get(base);
  ctx.ids.set(base, (seen ?? 0) + 1);
  return seen === undefined ? base : `${base}-${seen}`;
}

function parseBlocks(lines: string[], ctx: Context): Block[] {
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (isBlank(line)) {
      index++;
      continue;
    }

    // An HTML comment is dropped, so a page can carry notes for its editors.
    if (COMMENT_START.test(line)) {
      while (index < lines.length && !(lines[index] ?? "").includes("-->")) index++;
      index++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const indent = leadingSpaces(line);
      const body: string[] = [];
      index++;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (closesFence(current, marker)) break;
        body.push(current.slice(Math.min(indent, leadingSpaces(current))));
        index++;
      }
      index++;
      blocks.push({ type: "code", lang: fence[2] ?? "", value: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min((heading[1] ?? "#").length, 4) as 1 | 2 | 3 | 4;
      const text = (heading[2] ?? "").replace(/\s+#+$/, "");
      const children = parseInlines(text, ctx.schemes);
      const plain = inlineText(children);
      const id = uniqueId(ctx, plain);
      ctx.headings.push({ level, id, text: plain });
      blocks.push({ type: "heading", level, id, children });
      index++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? "")) {
        inner.push((lines[index] ?? "").replace(/^ {0,3}> ?/, ""));
        index++;
      }
      blocks.push(quoteBlock(parseBlocks(inner, ctx)));
      continue;
    }

    const next = lines[index + 1];
    if (line.includes("|") && next !== undefined && TABLE_SEPARATOR.test(next) && next.includes("-")) {
      const head = splitRow(line);
      const align = splitRow(next).map(alignOf);
      if (align.length === head.length) {
        const rows: Inline[][][] = [];
        index += 2;
        while (index < lines.length && !isBlank(lines[index]) && (lines[index] ?? "").includes("|")) {
          const cells = splitRow(lines[index] ?? "");
          rows.push(head.map((_, column) => parseInlines(cells[column] ?? "", ctx.schemes)));
          index++;
        }
        blocks.push({ type: "table", align, head: head.map((cell) => parseInlines(cell, ctx.schemes)), rows });
        continue;
      }
    }

    const marker = listMarker(line);
    if (marker !== null) {
      index = parseList(lines, index, marker, ctx, blocks);
      continue;
    }

    const paragraph: string[] = [line.trim()];
    index++;
    while (index < lines.length && !isBlank(lines[index]) && !interruptsParagraph(lines[index] ?? "")) {
      paragraph.push((lines[index] ?? "").trim());
      index++;
    }
    blocks.push({ type: "paragraph", children: parseInlines(paragraph.join("\n"), ctx.schemes) });
  }
  return blocks;
}

// A blockquote, or a callout when its first paragraph opens with a label such as **Note**.
function quoteBlock(children: Block[]): Block {
  const first = children[0];
  if (first?.type === "paragraph") {
    const label = first.children[0];
    if (label?.type === "strong") {
      const word = inlineText(label.children).replace(/[:.]$/, "").trim();
      const kind = CALLOUT_LABELS[word.toLowerCase()];
      if (kind !== undefined) {
        const rest = first.children.slice(1);
        const lead = rest[0];
        if (lead?.type === "text") {
          lead.value = lead.value.replace(/^[:.]?\s*/, "");
          if (lead.value === "") rest.shift();
        }
        const body: Block[] = rest.length > 0 ? [{ type: "paragraph", children: rest }, ...children.slice(1)] : children.slice(1);
        return { type: "quote", kind, title: word, children: body };
      }
    }
  }
  return { type: "quote", kind: null, title: null, children };
}

// Reads a list that starts at `start`, appends it to `blocks`, and returns the index after it.
function parseList(lines: string[], start: number, first: ListMarker, ctx: Context, blocks: Block[]): number {
  const items: Block[][] = [];
  let tight = true;
  let index = start;
  let marker: ListMarker | null = first;

  while (marker !== null) {
    const content: string[] = [marker.content];
    const indent = marker.contentIndent;
    index++;
    let blankBefore = false;
    while (index < lines.length) {
      const line = lines[index] ?? "";
      if (isBlank(line)) {
        content.push("");
        blankBefore = true;
        index++;
        continue;
      }
      if (leadingSpaces(line) >= indent) {
        content.push(line.slice(indent));
        blankBefore = false;
        index++;
        continue;
      }
      // A line that is not indented continues the item's last paragraph, unless a blank line came
      // before it or it starts another block.
      if (!blankBefore && !interruptsParagraph(line)) {
        content.push(line.trim());
        index++;
        continue;
      }
      break;
    }
    // Blank lines at the end of an item separate it from the next one.
    while (content.length > 0 && isBlank(content.at(-1))) {
      content.pop();
      if (index < lines.length) blankBefore = true;
    }
    if (content.slice(1).some((line, position) => isBlank(line) && !isBlank(content[position + 2]) && !isInsideFence(content, position + 1))) tight = false;
    items.push(parseBlocks(content, ctx));

    const candidate = listMarker(lines[index] ?? "");
    if (candidate === null || candidate.ordered !== first.ordered || candidate.bullet !== first.bullet || candidate.indent >= first.contentIndent) break;
    if (blankBefore) tight = false;
    marker = candidate;
  }

  blocks.push({ type: "list", ordered: first.ordered, start: first.start, tight, items });
  return index;
}

// Whether line `at` of an item lies inside a fenced code block, where blank lines say nothing about
// whether the list is loose.
function isInsideFence(lines: string[], at: number): boolean {
  let open: string | null = null;
  for (let index = 0; index < at; index++) {
    const line = lines[index] ?? "";
    if (open !== null) {
      if (closesFence(line, open)) open = null;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence !== null) open = fence[1] ?? "```";
  }
  return open !== null;
}

/** Parses a document. */
export function parseMarkdown(source: string, options: ParseOptions = {}): MarkdownDocument {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const ctx: Context = { ids: new Map(), headings: [], schemes: options.schemes ?? [] };
  const blocks = parseBlocks(lines, ctx);
  const title = ctx.headings.find((heading) => heading.level === 1)?.text ?? "";
  return { title, blocks, headings: ctx.headings };
}

/** Every link target in the blocks, in order, for checks. */
export function linksOf(blocks: readonly Block[]): string[] {
  const found: string[] = [];
  const inline = (nodes: readonly Inline[]): void => {
    for (const node of nodes) {
      if (node.type === "link") found.push(node.href);
      if (node.type === "strong" || node.type === "em" || node.type === "link") inline(node.children);
    }
  };
  const visit = (list: readonly Block[]): void => {
    for (const block of list) {
      switch (block.type) {
        case "heading":
        case "paragraph":
          inline(block.children);
          break;
        case "list":
          for (const item of block.items) visit(item);
          break;
        case "table":
          for (const cell of block.head) inline(cell);
          for (const row of block.rows) for (const cell of row) inline(cell);
          break;
        case "quote":
          visit(block.children);
          break;
        case "code":
        case "rule":
          break;
      }
    }
  };
  visit(blocks);
  return found;
}

/** The words of the blocks, for search: text, code, tables, and list items, separated by spaces. */
export function blockText(blocks: readonly Block[]): string {
  const parts: string[] = [];
  const visit = (list: readonly Block[]): void => {
    for (const block of list) {
      switch (block.type) {
        case "heading":
        case "paragraph":
          parts.push(inlineText(block.children));
          break;
        case "list":
          for (const item of block.items) visit(item);
          break;
        case "code":
          parts.push(block.value);
          break;
        case "table":
          parts.push(block.head.map(inlineText).join(" "));
          for (const row of block.rows) parts.push(row.map(inlineText).join(" "));
          break;
        case "quote":
          if (block.title !== null) parts.push(block.title);
          visit(block.children);
          break;
        case "rule":
          break;
      }
    }
  };
  visit(blocks);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export type HeadingBlock = Extract<Block, { type: "heading" }>;

export interface Section {
  heading: HeadingBlock;
  // The blocks after the heading, up to the next heading of the same level.
  blocks: Block[];
}

/** Splits blocks at the headings of `level` (2 for `##`): the blocks before the first one, and one section per heading. */
export function splitSections(blocks: readonly Block[], level: 1 | 2 | 3 | 4): { before: Block[]; sections: Section[] } {
  const before: Block[] = [];
  const sections: Section[] = [];
  for (const block of blocks) {
    if (block.type === "heading" && block.level === level) sections.push({ heading: block, blocks: [] });
    else (sections.at(-1)?.blocks ?? before).push(block);
  }
  return { before, sections };
}
