import assert from "node:assert/strict";
import { test } from "node:test";
import { findImports, tokenize } from "./tokens.ts";

const imports = (source: string): string[] => findImports(tokenize(source)).map((found) => `${found.line} ${found.specifier}`);

test("finds every form of import with its line", () => {
  const source = [
    'import a from "./a.ts";',
    "import type { B } from './b.ts';",
    'import "./side-effect.ts";',
    "import {",
    "  c,",
    '} from "./c.ts";',
    'export * from "./d.ts";',
    'export { e } from "./e.ts";',
    'const f = await import("./f.ts");',
    "const g = await import(`./g.ts`);",
    'type H = typeof import("./h.ts");',
    'const i = require("./i.cjs");',
    'import data from "./j.json" with { type: "json" };',
  ].join("\n");
  assert.deepEqual(imports(source), [
    "1 ./a.ts",
    "2 ./b.ts",
    "3 ./side-effect.ts",
    "6 ./c.ts",
    "7 ./d.ts",
    "8 ./e.ts",
    "9 ./f.ts",
    "10 ./g.ts",
    "11 ./h.ts",
    "12 ./i.cjs",
    "13 ./j.json",
  ]);
});

test("ignores imports inside comments, strings, templates, and regular expressions", () => {
  const source = [
    '// import a from "./comment.ts";',
    '/* import b from "./block.ts";',
    '   export * from "./block2.ts"; */',
    "const text = 'import c from \"./string.ts\"';",
    'const generated = `import d from "./template.ts"`;',
    'const pattern = /import e from ".\\/regex.ts"/;',
    "const computed = await import(`./${name}.ts`);",
    'const method = loader.import("./method.ts");',
    'import real from "./real.ts";',
  ].join("\n");
  assert.deepEqual(imports(source), ["9 ./real.ts"]);
});

test("tracks lines through multi-line comments, templates, and nested substitutions", () => {
  // One source line per element, so the expected line number can be read off.
  // prettier-ignore
  const source = [
    "/*",
    " * header",
    " */",
    "const a = `line ${b ? `nested ${c}` : { d: 1 }.d}",
    "more`;",
    'import x from "./x.ts";',
  ].join("\n");
  assert.deepEqual(imports(source), ["6 ./x.ts"]);
});

test("tells division from a regular expression", () => {
  const tokens = tokenize("const half = total / 2; const quote = /'/; const n = (a) / b / c;");
  assert.deepEqual(
    tokens.filter((token) => token.kind === "regex").map((token) => token.value),
    ["/'/"],
  );
  assert.equal(tokens.filter((token) => token.kind === "string").length, 0);
});

test("recovers at the end of the line from an unterminated string", () => {
  assert.deepEqual(imports('const broken = "no end\nimport x from "./x.ts";'), ["2 ./x.ts"]);
});
