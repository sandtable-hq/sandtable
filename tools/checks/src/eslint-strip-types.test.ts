import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ESLint } from "eslint";

// Lints text with the repository's own eslint.config.js, as if it were a file in tools/checks.
const ROOT = join(import.meta.dirname, "../../..");
const FILE = join(ROOT, "tools/checks/src/example.ts");

async function lint(code: string, options: { fix?: boolean } = {}): Promise<ESLint.LintResult> {
  const eslint = new ESLint({ cwd: ROOT, fix: options.fix ?? false });
  const [result] = await eslint.lintText(code, { filePath: FILE });
  assert.ok(result);
  return result;
}

test("TypeScript with types lints clean", async () => {
  const result = await lint(
    [
      'import type { Readable } from "node:stream";',
      'import { readFile } from "node:fs/promises";',
      "interface Options { path: string; limit?: number }",
      "export async function head<T extends string>(options: Options, _stream?: Readable): Promise<T> {",
      '  const text = (await readFile(options.path, "utf8")) as T;',
      "  return text.slice(0, options.limit ?? 10) as T;",
      "}",
      "",
    ].join("\n"),
  );
  assert.deepEqual(result.messages, []);
});

test("problems are reported at their line and column in the TypeScript source", async () => {
  const result = await lint('const typed: Record<string, number> = {};\nexport const same = typed == null || "a" == "b";\n');
  assert.deepEqual(
    result.messages.map((message) => `${message.line}:${message.column} ${message.ruleId}`),
    ["2:42 eqeqeq"],
  );
  const unused = await lint("const value: number = 1;\n");
  assert.deepEqual(
    unused.messages.map((message) => `${message.line}:${message.column} ${message.ruleId}`),
    ["1:7 no-unused-vars"],
  );
});

test("fixes apply to the TypeScript source, and a fix that would drop types is not applied", async () => {
  const safe = await lint('export const isText = (value: unknown): boolean => typeof value == "string";\n', { fix: true });
  assert.equal(safe.output, 'export const isText = (value: unknown): boolean => typeof value === "string";\n');
  // prefer-const rewrites the whole declaration from the stripped code, which would lose ": string".
  const typed = await lint('let name: string = "x";\nexport { name };\n', { fix: true });
  assert.equal(typed.output, undefined);
  assert.deepEqual(
    typed.messages.map((message) => message.ruleId),
    ["prefer-const"],
  );
});

test("syntax Node cannot strip is reported as a fatal error", async () => {
  const result = await lint("export const a = 1;\nexport enum Color { Red }\n");
  assert.equal(result.messages.length, 1);
  const [message] = result.messages;
  assert.equal(message?.fatal, true);
  assert.match(message?.message ?? "", /^Node cannot strip the types in this file: .*enum.*npm run typecheck/);
});
