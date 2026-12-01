import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGraph, relativeSpecifier, splitSpecifier, type GraphOptions, type Workspace } from "./modules.ts";

const WORKSPACES = new Map<string, Workspace>([
  ["@sandtable/model", { name: "@sandtable/model", dir: "packages/model", exports: { ".": "./src/index.ts" } }],
  ["@sandtable/install", { name: "@sandtable/install", dir: "packages/install", exports: { ".": "./src/index.ts" } }],
  ["@sandtable/testkit", { name: "@sandtable/testkit", dir: "packages/testkit", exports: { ".": "./src/index.ts" } }],
  ["@sandtable/web", { name: "@sandtable/web", dir: "apps/web", exports: { ".": "./src/main.ts" } }],
]);

function graph(files: Record<string, string>, entries: string[] = ["apps/cli/src/main.ts"]): Promise<Awaited<ReturnType<typeof compileGraph>>> {
  const options: GraphOptions = {
    root: "/repo",
    entries,
    workspaces: WORKSPACES,
    allowedExternals: new Set(["zod"]),
    read: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`no ${path}`);
      return text;
    },
  };
  return compileGraph(options);
}

test("a module is stripped of its types in place, and its imports point at the compiled files", async () => {
  const result = await graph({
    "apps/cli/src/main.ts": [
      "#!/usr/bin/env node",
      'import type { Spec } from "@sandtable/model";',
      'import { parse } from "@sandtable/model";',
      'import { run, type Io } from "./run.ts";',
      'import { z } from "zod";',
      'import { readFile } from "node:fs/promises";',
      "const spec: Spec = parse(z, readFile, run);",
      'export { type Io } from "./run.ts";',
      "",
    ].join("\n"),
    "apps/cli/src/run.ts": "export interface Io { out(text: string): void }\nexport function run(): number {\n  return 0;\n}\n",
    "packages/model/src/index.ts": 'export * from "./spec.ts";\n',
    "packages/model/src/spec.ts": "export type Spec = { name: string };\nexport const parse = (..._args: unknown[]): Spec => ({ name: 'x' });\n",
  });
  assert.deepEqual(
    result.modules.map((module) => [module.source, module.path]),
    [
      ["apps/cli/src/main.ts", "apps/cli/src/main.js"],
      ["apps/cli/src/run.ts", "apps/cli/src/run.js"],
      ["packages/model/src/index.ts", "packages/model/src/index.js"],
      ["packages/model/src/spec.ts", "packages/model/src/spec.js"],
    ],
  );
  const main = result.modules[0]?.code ?? "";
  const lines = main.split("\n");
  assert.equal(lines[0], "#!/usr/bin/env node");
  assert.equal(lines[1]?.trim(), "", "a type-only import is gone");
  assert.equal(lines[2], 'import { parse } from "../../../packages/model/src/index.js";');
  assert.match(lines[3] ?? "", /^import \{ run, +\} from "\.\/run\.js";$/);
  assert.equal(lines[4], 'import { z } from "zod";');
  assert.equal(lines[5], 'import { readFile } from "node:fs/promises";');
  assert.match(lines[6] ?? "", /^const spec +=/, "types become whitespace, so lines stay where they were");
  assert.match(lines[7] ?? "", /^export \{ +\} from "\.\/run\.js";$/);
  assert.equal(lines.length, 9);
  assert.deepEqual(result.externals, ["zod"]);
  assert.deepEqual(result.computedImports, []);
});

test("import() and import.meta.resolve() with a literal are followed; a computed import() is recorded", async () => {
  const result = await graph({
    "apps/cli/src/main.ts":
      'const lazy = await import("./lazy.ts");\nconst named = "x";\nawait import(named);\nconst model = import.meta.resolve("@sandtable/model");\nexport { lazy, model };\n',
    "apps/cli/src/lazy.ts": "export const value = 1;\n",
    "packages/model/src/index.ts": "export const model = 1;\n",
  });
  const main = result.modules.find((module) => module.source === "apps/cli/src/main.ts")?.code ?? "";
  assert.match(main, /import\("\.\/lazy\.js"\)/);
  assert.match(main, /import\.meta\.resolve\("\.\.\/\.\.\/\.\.\/packages\/model\/src\/index\.js"\)/);
  assert.deepEqual(
    result.modules.map((module) => module.path),
    ["apps/cli/src/lazy.js", "apps/cli/src/main.js", "packages/model/src/index.js"],
  );
  assert.deepEqual(result.computedImports, [{ module: "apps/cli/src/main.ts", line: 3 }]);
});

test("only packages/install finds files relative to itself", async () => {
  await assert.rejects(
    graph({ "apps/cli/src/main.ts": "const here = import.meta.dirname;\nexport { here };\n" }),
    /apps\/cli\/src\/main\.ts:1 finds a file relative to itself with import\.meta.*Ask packages\/install/,
  );
  await assert.rejects(
    graph({ "apps/cli/src/main.ts": 'export const url = import.meta.resolve("@sandtable/" + "mcp");\n' }),
    /finds a file relative to itself/,
  );
  const result = await graph({
    "apps/cli/src/main.ts": 'import { root } from "@sandtable/install";\nexport { root };\n',
    "packages/install/src/index.ts": "export const root = import.meta.dirname;\n",
  });
  assert.equal(result.modules.length, 2);
});

test("test code, web code, a package outside the allowlist, and a file that is not there stop the build, saying why", async () => {
  await assert.rejects(
    graph({
      "apps/cli/src/main.ts": 'import "./helper.ts";\n',
      "apps/cli/src/helper.ts": 'import { fake } from "@sandtable/testkit";\nexport { fake };\n',
    }),
    /test code would ship: apps\/cli\/src\/main\.ts -> apps\/cli\/src\/helper\.ts -> packages\/testkit\/src\/index\.ts/,
  );
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "./main.test.ts";\n' }), /test code would ship/);
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "../testing/world.ts";\n' }), /test code would ship/);
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "@sandtable/web";\n' }), /apps\/web\/src\/main\.ts is not a runtime module/);
  await assert.rejects(
    graph({ "apps/cli/src/main.ts": 'import "left-pad";\n' }),
    /imports left-pad, which is not a runtime package in dependency-allowlist\.json/,
  );
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "./gone.ts";\n' }), /apps\/cli\/src\/gone\.ts cannot be read/);
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "./data.json";\n' }), /which is not a \.ts module/);
  await assert.rejects(graph({ "apps/cli/src/main.ts": 'import "@sandtable/model/other";\n' }), /packages\/model\/package\.json does not export/);
  await assert.rejects(graph({ "apps/cli/src/main.ts": "enum Kind { A }\nexport { Kind };\n" }), /cannot be stripped of its types/);
});

test("specifiers: a package's name and subpath, and the relative path between two compiled files", () => {
  assert.deepEqual(splitSpecifier("@sandtable/mcp/main"), ["@sandtable/mcp", "./main"]);
  assert.deepEqual(splitSpecifier("@grpc/grpc-js"), ["@grpc/grpc-js", "."]);
  assert.deepEqual(splitSpecifier("zod"), ["zod", "."]);
  assert.deepEqual(splitSpecifier("zod/mini"), ["zod", "./mini"]);
  assert.equal(relativeSpecifier("apps/cli/src/main.js", "apps/cli/src/run.js"), "./run.js");
  assert.equal(relativeSpecifier("features/agents/server/launch.js", "packages/install/src/index.js"), "../../../packages/install/src/index.js");
});
