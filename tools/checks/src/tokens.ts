// A small tokenizer for TypeScript and JavaScript source. It knows enough of the grammar to tell code
// from comments, strings, template literals, and regular expressions, which is what the import and
// content rules need. It is not a parser and never fails: on malformed input it recovers at the end of
// the line.

export type TokenKind = "word" | "string" | "template" | "regex" | "punct";

export interface Token {
  kind: TokenKind;
  // For "string" and "template", the text between the delimiters, escapes left as written.
  value: string;
  // 1-based line where the token starts.
  line: number;
}

// After these words a "/" starts a regular expression rather than a division.
const EXPRESSION_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
  "export",
  "default",
]);

const WORD_CHAR = /[\p{L}\p{N}_$]/u;

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  // One entry per open "${" in a template literal: how many "{" are open inside that substitution.
  const substitutions: number[] = [];
  let index = 0;
  let line = 1;
  let regexAllowed = true;

  const push = (kind: TokenKind, value: string, at: number): void => {
    tokens.push({ kind, value, line: at });
  };

  // Reads template text from just after "`" or the "}" that closes a substitution.
  const readTemplateChunk = (): void => {
    const start = line;
    let value = "";
    while (index < length) {
      const char = source[index]!;
      if (char === "\\") {
        const next = source[index + 1] ?? "";
        if (next === "\n") line++;
        value += char + next;
        index += 2;
        continue;
      }
      if (char === "`") {
        index++;
        push("template", value, start);
        regexAllowed = false;
        return;
      }
      if (char === "$" && source[index + 1] === "{") {
        index += 2;
        push("template", value, start);
        substitutions.push(0);
        regexAllowed = true;
        return;
      }
      if (char === "\n") line++;
      value += char;
      index++;
    }
    push("template", value, start);
  };

  if (source.startsWith("#!")) {
    while (index < length && source[index] !== "\n") index++;
  }

  while (index < length) {
    const char = source[index]!;
    const next = source[index + 1];

    if (char === "\n") {
      line++;
      index++;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r" || char === "\f" || char === "\v" || char === "﻿") {
      index++;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < length && source[index] !== "\n") index++;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? length : end + 2;
      for (let at = index; at < stop; at++) if (source[at] === "\n") line++;
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      const start = line;
      let value = "";
      index++;
      while (index < length) {
        const current = source[index]!;
        if (current === "\\") {
          const escaped = source[index + 1] ?? "";
          if (escaped === "\n") line++;
          value += current + escaped;
          index += 2;
          continue;
        }
        if (current === char) {
          index++;
          break;
        }
        // A string cannot span lines. Recover here instead of swallowing the rest of the file.
        if (current === "\n") break;
        value += current;
        index++;
      }
      push("string", value, start);
      regexAllowed = false;
      continue;
    }
    if (char === "`") {
      index++;
      readTemplateChunk();
      continue;
    }
    if (char === "/" && regexAllowed) {
      const start = index;
      let inClass = false;
      index++;
      while (index < length) {
        const current = source[index]!;
        if (current === "\n") break;
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        else if (current === "/" && !inClass) {
          index++;
          break;
        }
        index++;
      }
      while (index < length && /[a-z]/i.test(source[index]!)) index++;
      push("regex", source.slice(start, index), line);
      regexAllowed = false;
      continue;
    }
    if (WORD_CHAR.test(char)) {
      const start = index;
      while (index < length && WORD_CHAR.test(source[index]!)) index++;
      const word = source.slice(start, index);
      push("word", word, line);
      regexAllowed = EXPRESSION_KEYWORDS.has(word);
      continue;
    }
    if (char === "{") {
      if (substitutions.length > 0) substitutions[substitutions.length - 1]!++;
      push("punct", char, line);
      index++;
      regexAllowed = true;
      continue;
    }
    if (char === "}") {
      index++;
      const open = substitutions.length > 0 ? substitutions[substitutions.length - 1]! : -1;
      if (open === 0) {
        substitutions.pop();
        readTemplateChunk();
        continue;
      }
      if (open > 0) substitutions[substitutions.length - 1] = open - 1;
      push("punct", char, line);
      regexAllowed = true;
      continue;
    }
    push("punct", char, line);
    index++;
    regexAllowed = char !== ")" && char !== "]";
  }

  return tokens;
}

export interface ImportReference {
  specifier: string;
  line: number;
}

// Module specifiers the source refers to: static imports and re-exports, side-effect imports, dynamic
// import() and import types with a literal argument, and require(). Type-only imports count.
// A dynamic import with a computed argument cannot be resolved and is not reported.
export function findImports(tokens: readonly Token[]): ImportReference[] {
  const found: ImportReference[] = [];
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    const isLiteral = token.kind === "string" || (token.kind === "template" && tokens[at + 1]?.value === ")" && tokens[at - 1]?.value === "(");
    if (!isLiteral) continue;
    const previous = tokens[at - 1];
    const beforePrevious = tokens[at - 2];
    const afterKeyword = token.kind === "string" && previous?.kind === "word" && (previous.value === "from" || previous.value === "import");
    const asCall =
      previous?.kind === "punct" &&
      previous.value === "(" &&
      beforePrevious?.kind === "word" &&
      (beforePrevious.value === "import" || beforePrevious.value === "require") &&
      tokens[at - 3]?.value !== ".";
    if (afterKeyword || asCall) found.push({ specifier: token.value, line: token.line });
  }
  return found;
}
