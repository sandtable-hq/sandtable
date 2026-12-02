// Every preset in presets/ is a network spec at sandtable/v2 the model accepts, names the pinned stack,
// and renders in the shared layout without problems and within the reference machine's memory.

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseNetworkFile, resolveNetwork, type NetworkSpec } from "@sandtable/model";
import { loadStack, render, repoRoot } from "./fakes.ts";
import { recordOf } from "./record.ts";

const stack = await loadStack();
const presets = join(repoRoot, "presets");
const names = (await readdir(presets)).filter((name) => name.endsWith(".json")).sort();
// Docker Desktop's memory on the reference machine (PLAN.md section 3).
const REFERENCE_DOCKER_MIB = 7836;

// A preset's network, resolved as Sandtable reads it. A preset lists no app.
async function presetSpec(name: string): Promise<NetworkSpec> {
  const head = parseNetworkFile(JSON.parse(await readFile(join(presets, name), "utf8")));
  assert.ok(head.ok, head.ok ? "" : JSON.stringify(head.problems));
  const resolved = resolveNetwork(head.value, []);
  assert.ok(resolved.ok, resolved.ok ? "" : JSON.stringify(resolved.problems));
  return resolved.value.spec;
}

test("the planned presets exist", () => {
  for (const name of ["minimal.json", "ten-validators.json"]) assert.ok(names.includes(name), name);
});

for (const name of names) {
  test(`preset ${name} parses, names the pinned stack, and renders`, async () => {
    const spec = await presetSpec(name);
    assert.equal(spec.stack, stack.id);
    assert.equal(spec.runtime.layout, "shared");
    assert.equal(`${spec.name}.json`, name);
    const validators = spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
    const rendered = render(spec, stack, Object.fromEntries(validators.map((id) => [id, "secret"])), `/sandtable/${spec.name}`);
    assert.deepEqual(rendered.problems, []);
    const record = recordOf(rendered);
    assert.equal(record?.units.length, 1 + validators.length);
    assert.equal(record?.estimateMiB, 4200 + 300 * validators.length);
    assert.ok((record?.estimateMiB ?? Infinity) < REFERENCE_DOCKER_MIB, "the preset must pass pre-flight on the reference machine");
  });
}

test("minimal is an SV and one validator, ten-validators an SV and ten", async () => {
  const count = async (name: string): Promise<number> => {
    return (await presetSpec(name)).units.filter((unit) => unit.kind === "validator").length;
  };
  assert.equal(await count("minimal.json"), 1);
  assert.equal(await count("ten-validators.json"), 10);
});
