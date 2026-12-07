// ESLint for a TypeScript repository without a TypeScript parser: the strip-types processor hands
// ESLint the code with its types blanked out. See tools/README.md.

import { builtinRules } from "eslint/use-at-your-own-risk";
import { STRIPPED_BLOCK, stripTypes } from "./tools/checks/src/eslint-strip-types.ts";

// ESLint's recommended rules, read from ESLint itself. @eslint/js would give the same set but is not in
// dependency-allowlist.json.
const recommended = Object.fromEntries([...builtinRules].filter(([, rule]) => rule.meta?.docs?.recommended).map(([name]) => [name, "error"]));

// tsc already reports these, with type information ESLint lacks once types are stripped.
const coveredByTypeScript = [
  "constructor-super",
  "getter-return",
  "no-class-assign",
  "no-const-assign",
  "no-dupe-args",
  "no-dupe-class-members",
  "no-dupe-keys",
  "no-func-assign",
  "no-import-assign",
  "no-new-native-nonconstructor",
  "no-obj-calls",
  "no-redeclare",
  "no-setter-return",
  "no-this-before-super",
  "no-undef",
  "no-unreachable",
  "no-unsafe-negation",
  "no-with",
];

/** @type {import("eslint").Linter.RulesRecord} */
const rules = {
  ...recommended,
  ...Object.fromEntries(coveredByTypeScript.map((name) => [name, "off"])),
  "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-var": "error",
  "prefer-const": "error",
};

/** @type {import("eslint").Linter.Config[]} */
export default [
  {
    // Output directories from .gitignore, state folders (.workbench/ holds the M0 spike's files), agent
    // worktrees (whole checkouts under .claude/), and .tsx files, which Node's type stripper cannot read.
    ignores: ["**/dist/", "**/build/", "**/out/", "**/release/", "**/coverage/", "**/.sandtable/", "**/.workbench/", ".claude/", "external/", "**/*.tsx"],
  },
  {
    files: ["**/*.ts", "**/*.mts", "**/*.cts"],
    processor: stripTypes,
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs", ...["ts", "mts", "cts"].map((extension) => `**/*.${extension}/*${STRIPPED_BLOCK}`)],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules,
  },
];
