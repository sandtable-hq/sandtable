import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignBlocks,
  estimateMiB,
  partyHint,
  renderShared,
  secretVariable,
  validateDescription,
  validateRendered,
  type SharedDescription,
} from "./shared.ts";
import type { StackManifest } from "./stack.ts";

const stack: StackManifest = {
  id: "splice-0.10.3",
  splice: "0.10.3",
  canton: "3.7.4",
  damlSdk: "3.7.3",
  minCompose: "2.26.0",
  upstream: { repository: "canton-network/splice", tag: "0.10.3", path: "cluster/compose" },
  upstreamFiles: {},
};

const description: SharedDescription = { network: "t1", portBase: 21000, validators: ["bank-a", "bank-b", "issuer"] };
const secrets = { "bank-a": "secret-a", "bank-b": "secret-b", issuer: "secret-c" };

function render(included: Record<string, string> = secrets) {
  return renderShared({ description, stack, blocks: assignBlocks(description.validators, {}), included });
}

test("party hints have the form upstream requires, also for ids with hyphens", () => {
  assert.equal(partyHint("bank-a"), "wb-banka-1");
  assert.match(partyHint("asset-issuer-2"), /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d+$/);
});

test("port blocks stay put when a validator is removed or added", () => {
  const first = assignBlocks(["a", "b", "c"], {});
  assert.deepEqual(first, { a: 1, b: 2, c: 3 });
  const removed = assignBlocks(["a", "c"], first);
  assert.equal(removed.c, 3);
  const added = assignBlocks(["a", "c", "d"], removed);
  assert.equal(added.d, 2);
  assert.equal(added.c, 3);
});

test("invalid descriptions are rejected with a reason", () => {
  assert.deepEqual(validateDescription(description), []);
  const bad = validateDescription({ network: "Bad_Name", portBase: 21050, validators: ["sv", "a", "a", "x-y", "xy"] });
  assert.ok(bad.some((problem) => problem.includes("network name")));
  assert.ok(bad.some((problem) => problem.includes("portBase")));
  assert.ok(bad.some((problem) => problem.includes('"sv" is a name upstream uses')));
  assert.ok(bad.some((problem) => problem.includes("appears twice")));
  assert.ok(bad.some((problem) => problem.includes("same party hint")));
  assert.ok(validateDescription({ network: "n", portBase: 49000, validators: ["a", "b"] }).some((problem) => problem.includes("ephemeral")));
});

test("rendering is deterministic", () => {
  assert.deepEqual(render(), render());
});

test("secrets do not change the node configuration or reach a mounted file", () => {
  const one = render();
  const other = render({ "bank-a": "x", "bank-b": "y", issuer: "z" });
  assert.equal(one.hash, other.hash);
  for (const file of one.generated.filter((generated) => !generated.private)) {
    assert.ok(!file.content.includes("secret-a"), `${file.path} holds a secret`);
  }
  const overlay = one.generated.find((generated) => generated.path === "overlay.yaml");
  assert.ok(overlay?.private);
  assert.ok(overlay?.content.includes(`${secretVariable("bank-a")}: "secret-a"`));
});

test("a dollar sign in a secret survives Compose interpolation", () => {
  const rendered = render({ "bank-a": "a$b" });
  assert.ok(rendered.generated.find((generated) => generated.path === "overlay.yaml")?.content.includes('"a$$b"'));
});

test("validators without a secret are left out, and adding one changes the hash", () => {
  const firstPhase = render({});
  assert.equal(firstPhase.validators.length, 0);
  const secondPhase = render();
  assert.equal(secondPhase.validators.length, 3);
  assert.notEqual(firstPhase.hash, secondPhase.hash);
});

test("ports are on loopback, unique, and replace upstream's instead of adding to them", () => {
  const rendered = render();
  assert.deepEqual(validateRendered(rendered), []);
  assert.equal(new Set(rendered.publishedPorts).size, rendered.publishedPorts.length);
  const overlay = rendered.generated.find((generated) => generated.path === "overlay.yaml")?.content ?? "";
  assert.equal((overlay.match(/ports: !override/g) ?? []).length, 4);
  assert.ok(!/"(?!127\.0\.0\.1)\d+\.\d+\.\d+\.\d+:\d+:\d+"/.test(overlay));
});

test("each validator is one participant block and one validator app block", () => {
  const rendered = render();
  const canton = rendered.generated.find((generated) => generated.path.endsWith("canton/app.conf"))?.content ?? "";
  const splice = rendered.generated.find((generated) => generated.path.endsWith("splice/app.conf"))?.content ?? "";
  assert.equal((canton.match(/= \$\{_participant\}/g) ?? []).length, 3);
  assert.equal((splice.match(/= \$\{_validator_backend\}/g) ?? []).length, 3);
  assert.ok(splice.includes('validator-party-hint = "wb-banka-1"'));
});

test("the config hash is in the mounted path, so changed content means a changed container", () => {
  const rendered = render();
  const overlay = rendered.generated.find((generated) => generated.path === "overlay.yaml")?.content ?? "";
  assert.ok(overlay.includes(`/config/${rendered.hash}/canton:/app/app-user/on:ro`));
  assert.ok(overlay.includes(`/config/${rendered.hash}/splice:/app/app-user/on:ro`));
});

test("a parked validator keeps its place but is not rendered", () => {
  const parked = { ...description, validators: ["bank-a", "issuer"], parked: ["bank-b"] };
  assert.deepEqual(validateDescription(parked), []);
  const blocks = assignBlocks([...parked.validators, ...parked.parked], assignBlocks(description.validators, {}));
  assert.equal(blocks["bank-b"], 2);
  const rendered = renderShared({ description: parked, stack, blocks, included: secrets });
  assert.deepEqual(rendered.validators.map((v) => v.id), ["bank-a", "issuer"]);
  assert.ok(validateDescription({ ...description, parked: ["bank-a"] }).some((problem) => problem.includes("appears twice")));
});

test("participants get small connection pools, the SV's through upstream's extra-config variable", () => {
  const rendered = render();
  const canton = rendered.generated.find((generated) => generated.path.endsWith("canton/app.conf"))?.content ?? "";
  assert.equal((canton.match(/storage\.parameters\.max-connections = 8/g) ?? []).length, 3);
  assert.equal((canton.match(/parameters\.ledger-api-server\.indexer\.ingestion-parallelism = 2/g) ?? []).length, 3);
  const overlay = rendered.generated.find((generated) => generated.path === "overlay.yaml")?.content ?? "";
  assert.ok(overlay.includes("ADDITIONAL_CONFIG_SANDTABLE_SV_POOLS"));
});

test("the memory estimate grows by validator", () => {
  assert.equal(estimateMiB(10) - estimateMiB(9), 300);
  assert.ok(estimateMiB(10) < 7836, "ten validators must pass pre-flight on the reference machine");
});
