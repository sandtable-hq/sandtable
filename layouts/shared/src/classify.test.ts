import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStack, render, specOf } from "./fakes.ts";
import { sharedLayout } from "./index.ts";

const stack = await loadStack();
const spec = specOf({
  name: "demo",
  stack: stack.id,
  runtime: { portBase: 21000 },
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator" },
  ],
});

test("a first start starts everything and interrupts nothing", () => {
  const cost = sharedLayout.classify(null, render(spec, stack, {}));
  assert.deepEqual(cost, { restarts: [], expectedSeconds: 135, class: "safe" });
});

test("the same configuration again costs nothing", () => {
  const rendered = render(spec, stack, { "bank-a": "a" });
  assert.deepEqual(sharedLayout.classify(rendered, render(spec, stack, { "bank-a": "a" })), { restarts: [], expectedSeconds: 0, class: "safe" });
});

test("adding, parking, or removing a validator restarts Canton and Splice, never Postgres", () => {
  const one = render(spec, stack, { "bank-a": "a" });
  const two = render(spec, stack, { "bank-a": "a", "bank-b": "b" });
  const added = sharedLayout.classify(one, two);
  assert.deepEqual(added.restarts, ["canton", "splice"]);
  assert.equal(added.class, "disruptive");
  assert.equal(added.expectedSeconds, 90 + 2 * 10);
  const parked = sharedLayout.classify(two, one);
  assert.deepEqual(parked.restarts, ["canton", "splice"]);
  assert.equal(parked.class, "disruptive");
});

test("a rendering without the layout's record is assumed to restart every host", () => {
  const rendered = render(spec, stack, { "bank-a": "a" });
  const foreign = { ...rendered, files: rendered.files.filter((file) => !file.path.endsWith("layout.json")) };
  assert.deepEqual(sharedLayout.classify(foreign, rendered).restarts, ["postgres", "canton", "splice"]);
});

test("every unit kind runs in named hosts", () => {
  assert.deepEqual(sharedLayout.hostsOf("validator"), ["postgres", "canton", "splice"]);
  assert.deepEqual(sharedLayout.hostsOf("sv"), ["postgres", "canton", "splice"]);
  assert.deepEqual(sharedLayout.hostsOf("synchronizer"), ["postgres", "canton"]);
  assert.equal(sharedLayout.name, "shared");
});
