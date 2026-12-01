import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { UPSTREAM_FILES } from "@sandtable/layout-shared";
import { StackManifestSchema } from "@sandtable/model";
import { COUPLING_RULES, couplingReasons } from "./coupling.ts";

const LAYOUT = new Set(["localnet/compose.yaml"]);

function ruleIds(path: string, layout: ReadonlySet<string> = LAYOUT): string[] {
  return COUPLING_RULES.filter((rule) => rule.matches(path, layout)).map((rule) => rule.id);
}

test("flags Compose files, env files, start.sh, and the role files the unit kinds follow", () => {
  assert.deepEqual(ruleIds("localnet/compose.yaml"), ["shared-layout", "compose"]);
  assert.deepEqual(ruleIds("validator/compose-disable-auth.yaml"), ["compose"]);
  assert.deepEqual(ruleIds("validator/compose.yml"), ["compose"]);
  assert.deepEqual(ruleIds("validator/.env"), ["env"]);
  assert.deepEqual(ruleIds("localnet/env/splice.env"), ["env"]);
  assert.deepEqual(ruleIds("localnet/compose.env"), ["env"]);
  assert.deepEqual(ruleIds("localnet/env/common.env"), ["env", "sv-ports"]);
  assert.deepEqual(ruleIds("sv/start.sh"), ["start-script"]);
  assert.deepEqual(ruleIds("localnet/conf/canton/app-user/app.conf"), ["validator-model"]);
  assert.deepEqual(ruleIds("localnet/conf/splice/app-user/app-auth.conf"), ["validator-model"]);
  assert.deepEqual(ruleIds("localnet/conf/canton/sv/app.conf"), ["sv-ports"]);
  assert.deepEqual(ruleIds("localnet/conf/console/app-user/app.conf"), []);
  assert.deepEqual(ruleIds("validator/stop.sh"), []);
  assert.deepEqual(ruleIds("validator/composer.yaml"), []);
  assert.deepEqual(ruleIds("validator/nginx.conf"), []);
});

test("each reason is one sentence", () => {
  for (const rule of COUPLING_RULES) assert.match(rule.reason, /^[A-Z][^]*\.$/, rule.id);
  assert.deepEqual(couplingReasons("validator/nginx.conf", LAYOUT), []);
});

// If a manifest stopped pinning a file the shared layout reads, the layout could not run on that
// stack. A bump that removes one shows it in its report; this test keeps the committed manifests honest.
test("every stack manifest in this repository pins every file the shared layout reads", async () => {
  const stacks = join(import.meta.dirname, "..", "..", "..", "stacks");
  const names = (await readdir(stacks)).filter((name) => name.endsWith(".json") && !name.endsWith(".qualification.json"));
  assert.ok(names.length > 0);
  for (const name of names) {
    const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(stacks, name), "utf8")));
    for (const path of UPSTREAM_FILES) assert.ok(manifest.upstreamFiles[path] !== undefined, `${name} does not pin ${path}`);
    for (const path of Object.keys(manifest.upstreamFiles).filter((file) => /\/app-user\//.test(file) && !file.includes("/console/"))) {
      assert.deepEqual(ruleIds(path, new Set(UPSTREAM_FILES)), ["validator-model"], path);
    }
  }
});
