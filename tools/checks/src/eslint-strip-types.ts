// An ESLint processor that lets ESLint's own parser read TypeScript. It replaces type annotations with
// whitespace using Node's built-in stripper, the same one that runs our code, so every line and column
// stays where it was. This covers syntax Node can strip, which is all the syntax this repository
// allows. Rules that need type information are out of reach; tsc covers types. JSX is not supported by
// the stripper, so .tsx files are not linted this way.

import { stripTypeScriptTypes } from "node:module";
import type { Linter, Rule } from "eslint";

// The name ESLint gives the stripped code block. Configure rules for it with files: ["**/*.ts/*stripped.js"].
export const STRIPPED_BLOCK = "stripped.js";

interface Pending {
  original: string;
  stripped: string | undefined;
  error: string | undefined;
}

// ESLint calls preprocess and then postprocess for one file before it moves to the next.
const pending = new Map<string, Pending>();

// A fix rewrites a range with text taken from the stripped code. If that range held types, applying
// the fix to the TypeScript source would delete them, so such fixes are dropped.
function keepsTypes(fix: Rule.Fix | undefined, file: Pending): boolean {
  if (!fix || file.stripped === undefined) return true;
  const [start, end] = fix.range;
  return file.original.slice(start, end) === file.stripped.slice(start, end);
}

export const stripTypes: Linter.Processor = {
  meta: { name: "strip-types", version: "1.0.0" },
  supportsAutofix: true,
  preprocess(text, filename) {
    try {
      const stripped = stripTypeScriptTypes(text, { mode: "strip" });
      pending.set(filename, { original: text, stripped, error: undefined });
      return [{ text: stripped, filename: STRIPPED_BLOCK }];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pending.set(filename, { original: text, stripped: undefined, error: message.split("\n")[0] ?? message });
      return [];
    }
  },
  postprocess(messages, filename) {
    const file = pending.get(filename);
    pending.delete(filename);
    if (!file) return messages.flat();
    if (file.error !== undefined) {
      // The stripper gives no position. tsc, with erasableSyntaxOnly, reports where the syntax is.
      return [
        {
          ruleId: null,
          fatal: true,
          severity: 2,
          message: `Node cannot strip the types in this file: ${file.error}. Run npm run typecheck to find it`,
          line: 1,
          column: 1,
        },
      ];
    }
    return messages.flat().map((message) => {
      if (keepsTypes(message.fix, file)) return message;
      const { fix: _dropped, ...rest } = message;
      return rest;
    });
  },
};
