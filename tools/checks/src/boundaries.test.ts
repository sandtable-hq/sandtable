import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { checkBoundaries } from "./boundaries.ts";
import { ALLOWLIST, manifest, tree } from "./fixture-tree.ts";
import { words } from "./rules.ts";

// A repository with two features and two unit kinds that follows every rule.
const CLEAN: Record<string, string> = {
  "dependency-allowlist.json": ALLOWLIST,
  "package.json": manifest({ name: "repo", workspaces: ["features/*", "units/*", "packages/*"] }),
  "packages/model/package.json": manifest({ name: "@repo/model", exports: { ".": "./src/index.ts" } }),
  "packages/model/src/index.ts": "export interface Route { path: string }\n",
  "packages/runtime/package.json": manifest({ name: "@repo/runtime" }),
  "packages/runtime/src/compose.ts": 'import { spawn } from "node:child_process";\nexport const composeUp = () => spawn("docker", ["compose", "up"]);\n',
  "features/ledger/package.json": manifest({ name: "@repo/ledger", exports: { "./shared": "./shared/index.ts", "./*": "./*/index.ts" } }),
  "features/ledger/shared/index.ts":
    'import type { Route } from "@repo/model";\nimport { other } from "./other.ts";\nexport const routes: Route[] = [other];\n',
  "features/ledger/shared/other.ts": 'export const other = { path: "/api/ledger" };\n',
  "features/ledger/shared/index.test.ts":
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { routes } from "./index.ts";\ntest("x", () => assert.ok(routes));\n',
  "features/ledger/server/index.ts":
    'import { readFile } from "node:fs/promises";\nimport { routes } from "../shared/index.ts";\nimport { other } from "@repo/ledger/shared";\nexport { readFile, routes, other };\n',
  "features/ledger/web/index.ts": 'import { routes } from "../shared/index.ts";\nimport react from "react";\nexport { routes, react };\n',
  "features/topology/package.json": manifest({ name: "@repo/topology" }),
  "features/topology/web/index.ts": "export const screen = 1;\n",
  "units/validator/package.json": manifest({ name: "@repo/validator" }),
  "units/validator/index.ts": [
    'import type { Route } from "@repo/model";',
    "// The layout turns these needs into Docker Compose services. Comments are exempt.",
    'export const contribute = () => ({ databases: ["participant", "validator"], ports: [5001] });',
    'export const composedOf = (parts: string[]): string => parts.join("");',
    "export type R = Route;",
    "",
  ].join("\n"),
  "units/validator/README.md": "Turned into Compose services by a layout.\n",
  "units/sv/index.ts": 'export const kind = "sv";\n',
  "units/README.md": "A unit kind never refers to Compose.\n",
  "packages/testkit/package.json": manifest({ name: "@repo/testkit", exports: { ".": "./src/index.ts" } }),
  "packages/testkit/src/index.ts": 'import type { Route } from "@repo/model";\nexport const fake: Route = { path: "/" };\n',
  "packages/runtime/src/compose.test.ts": 'import { fake } from "@repo/testkit";\nexport { fake };\n',
  "packages/runtime/src/testing/driver.ts": 'import { fake } from "../../../testkit/src/index.ts";\nexport { fake };\n',
  "apps/web/src/app.spec.ts": 'import { fake } from "@repo/testkit";\nexport { fake };\n',
  "e2e/lifecycle/lifecycle.qual.ts": 'import { fake } from "@repo/testkit";\nexport { fake };\n',
  "e2e/harness/suite.ts": 'import { fake } from "../../packages/testkit/src/index.ts";\nexport { fake };\n',
};

async function violations(t: TestContext, changes: Record<string, string>): Promise<string[]> {
  const root = await tree(t, { ...CLEAN, ...changes });
  return (await checkBoundaries(root)).violations.map((violation) => `${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`);
}

test("a repository that follows every rule passes", async (t) => {
  const root = await tree(t, CLEAN);
  const result = await checkBoundaries(root);
  assert.deepEqual(result.violations, []);
  assert.match(result.summary, /^\d+ source files$/);
});

test("a feature importing another feature is reported, by relative path or by package name", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "features/ledger/web/panel.ts": 'import { screen } from "../../topology/web/index.ts";\nimport type { X } from "@repo/topology/web/index.ts";\n',
    }),
    [
      'features/ledger/web/panel.ts:1 [feature-isolation] features/ledger imports features/topology ("../../topology/web/index.ts")',
      'features/ledger/web/panel.ts:2 [feature-isolation] features/ledger imports features/topology ("@repo/topology/web/index.ts")',
    ],
  );
});

test("web/ and server/ of the same feature never import each other", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "features/ledger/web/a.ts": 'import { readFile } from "../server/index.ts";\n',
      "features/ledger/server/a.ts": '\nimport type { Screen } from "@repo/ledger/web";\n',
    }),
    [
      'features/ledger/server/a.ts:2 [feature-entry-points] server/ imports web/ ("@repo/ledger/web"). server/ may import only server/ and shared/',
      'features/ledger/web/a.ts:1 [feature-entry-points] web/ imports server/ ("../server/index.ts"). web/ may import only web/ and shared/',
    ],
  );
});

test("shared/ imports only shared/, and nothing imports the feature root from an entry point", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "features/ledger/index.ts": 'export * from "./server/index.ts";\n',
      "features/ledger/shared/a.ts": 'import { readFile } from "../server/index.ts";\n',
      "features/ledger/web/a.ts": 'import * as all from "../index.ts";\n',
    }),
    [
      'features/ledger/shared/a.ts:1 [feature-entry-points] shared/ imports server/ ("../server/index.ts"). shared/ may import only shared/',
      'features/ledger/web/a.ts:1 [feature-entry-points] web/ imports the root of features/ledger ("../index.ts"). web/ may import only web/ and shared/',
    ],
  );
});

test("shared/ imports no Node built-ins and no platform-bound module, except in tests", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "features/ledger/shared/a.ts": [
        'import { readFile } from "node:fs/promises";',
        'import { EventEmitter } from "events";',
        'import { createRoot } from "react-dom/client";',
        'import * as grpc from "@grpc/grpc-js";',
        'import { up } from "../../../packages/runtime/src/compose.ts";',
        'import { z } from "zod";',
        "",
      ].join("\n"),
      "features/ledger/shared/a.test.ts": 'import { test } from "node:test";\n',
    }),
    [
      'features/ledger/shared/a.ts:1 [feature-shared-platform] shared/ imports the Node built-in "node:fs/promises"',
      'features/ledger/shared/a.ts:2 [feature-shared-platform] shared/ imports the Node built-in "events"',
      'features/ledger/shared/a.ts:3 [feature-shared-platform] shared/ imports the browser-only package "react-dom"',
      'features/ledger/shared/a.ts:4 [feature-shared-platform] shared/ imports the Node-only package "@grpc/grpc-js"',
      'features/ledger/shared/a.ts:5 [feature-shared-platform] shared/ imports packages/runtime/, which is bound to a platform ("../../../packages/runtime/src/compose.ts")',
    ],
  );
});

test("code that is not a test importing the testkit is reported", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "packages/runtime/src/driver.ts": 'import { fake } from "@repo/testkit";\nexport { fake };\n',
      "apps/web/src/mock/daemon.ts": '\nimport type { Route } from "../../../../packages/testkit/src/index.ts";\n',
      "packages/runtime/src/attest.ts": 'import { fake } from "@repo/testkit";\nexport { fake };\n',
    }),
    [
      'apps/web/src/mock/daemon.ts:2 [testkit-only-in-tests] apps/web/src/mock/daemon.ts is not test code and imports packages/testkit ("../../../../packages/testkit/src/index.ts"). Fakes and fixtures stay out of what ships',
      'packages/runtime/src/attest.ts:1 [testkit-only-in-tests] packages/runtime/src/attest.ts is not test code and imports packages/testkit ("@repo/testkit"). Fakes and fixtures stay out of what ships',
      'packages/runtime/src/driver.ts:1 [testkit-only-in-tests] packages/runtime/src/driver.ts is not test code and imports packages/testkit ("@repo/testkit"). Fakes and fixtures stay out of what ships',
    ],
  );
});

test("qualification suites and Playwright specs count as tests where tests are exempt", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "features/ledger/shared/flow.qual.ts": 'import { spawn } from "node:child_process";\nexport { spawn };\n',
      "features/ledger/shared/flow.spec.ts": 'import { readFile } from "node:fs/promises";\nexport { readFile };\n',
    }),
    [],
  );
});

test("a unit kind importing another unit kind is reported, by relative path or by package name", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "units/sv/a.ts": 'import { contribute } from "../validator/index.ts";\nexport { kind } from "@repo/validator";\n',
    }),
    [
      'units/sv/a.ts:1 [unit-isolation] units/sv imports units/validator ("../validator/index.ts")',
      'units/sv/a.ts:2 [unit-isolation] units/sv imports units/validator ("@repo/validator")',
    ],
  );
});

test("a unit kind importing a layout or the runtime driver is reported", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "layouts/shared/index.ts": "export const render = 1;\n",
      "units/sv/a.ts": 'import { render } from "../../layouts/shared/index.ts";\nimport type { Up } from "@repo/runtime/src/compose.ts";\n',
    }),
    [
      'units/sv/a.ts:1 [unit-no-layout] units/sv imports layouts/ ("../../layouts/shared/index.ts")',
      'units/sv/a.ts:2 [unit-no-layout] units/sv imports packages/runtime/ ("@repo/runtime/src/compose.ts")',
      'units/sv/a.ts:2 [unit-no-compose] mentions "compose"',
    ],
  );
});

test("a unit kind mentioning Docker or Compose in code, strings, file names, or config files is reported", async (t) => {
  assert.deepEqual(
    await violations(t, {
      "units/sv/a.ts": [
        "// Comments may say Docker Compose.",
        "export const service = { image: `x`, project: composeProject };",
        'export const file = "docker-compose.yaml";',
        "export const note = `first line",
        "  uses DockerHub`;",
        "",
      ].join("\n"),
      "units/sv/compose.ts": "export {};\n",
      "units/sv/overlay.yaml": "services:\n  x:\n    restart: no # compose would restart it\n",
    }),
    [
      'units/sv/a.ts:2 [unit-no-compose] mentions "compose"',
      'units/sv/a.ts:3 [unit-no-compose] mentions "docker"',
      'units/sv/a.ts:5 [unit-no-compose] mentions "docker"',
      'units/sv/compose.ts:1 [unit-no-compose] the file name mentions "compose"',
      'units/sv/overlay.yaml:3 [unit-no-compose] mentions "compose"',
    ],
  );
});

test("words splits identifiers so that only whole words match", () => {
  assert.deepEqual(words("dockerCompose COMPOSE_FILE composedOf composer DockerHub"), [
    "docker",
    "compose",
    "compose",
    "file",
    "composed",
    "of",
    "composer",
    "docker",
    "hub",
  ]);
});
