import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { EXPERIMENTS, type Experiment } from "../experiments/catalog.ts";
import { parseIds, selectSteps } from "./select.ts";
import { HOSTS, NETWORKS, buildSteps, networksOf, portRange, type Step } from "./steps.ts";

const repo = join(import.meta.dirname, "..", "..");
const catalog = (tenValidators = false): Step[] => buildSteps({ experiments: EXPERIMENTS, exists: (path) => existsSync(join(repo, path)), tenValidators });

test("every qualification suite file under e2e/ is one step, and every experiment of the catalog is one", async () => {
  const steps = catalog();
  const files = new Map<string, string>();
  for (const step of steps) for (const file of step.files) files.set(file, step.id);
  const suites: string[] = [];
  for (const dir of await readdir(join(repo, "e2e"), { withFileTypes: true })) {
    if (!dir.isDirectory() || ["harness", "spike", "experiments", "a0"].includes(dir.name)) continue;
    for (const name of await readdir(join(repo, "e2e", dir.name))) if (name.endsWith(".qual.ts")) suites.push(`e2e/${dir.name}/${name}`);
  }
  assert.ok(suites.length >= 14, "the repository's suites are found");
  for (const file of suites) assert.ok(files.has(file), `${file} has a step`);
  for (const experiment of EXPERIMENTS) assert.equal(files.get(`e2e/experiments/${experiment.file}`), experiment.id.toLowerCase());
  assert.equal(new Set(steps.map((step) => step.id)).size, steps.length, "ids are unique");
});

test("the order: prepare, the experiments and the stop of qual-a0, then suites, with recovery last", () => {
  const ids = catalog().map((step) => step.id);
  assert.equal(ids[0], "prepare");
  const experiments = EXPERIMENTS.map((experiment) => experiment.id.toLowerCase());
  assert.deepEqual(ids.slice(1, 1 + experiments.length), experiments);
  assert.equal(ids[1 + experiments.length], "a0-stop");
  assert.equal(ids.at(-1), "recovery");
  assert.ok(ids.indexOf("deploy") < ids.indexOf("ledger"), "ledger needs the two-party transaction deploy makes");
  assert.ok(ids.indexOf("shared-layout") < ids.indexOf("lifecycle"), "the cheapest first");
});

test("each step says what it needs, and only recovery disrupts anything outside Sandtable", () => {
  for (const step of catalog()) {
    assert.ok(step.title && step.proves && step.files.length > 0 && step.minutes > 0, step.id);
    if (step.host !== null) assert.equal(step.network, HOSTS[step.host].network, `${step.id} uses its host's network`);
    if (step.network !== null) assert.ok(step.memoryMiB >= 4200, `${step.id} needs at least an SV's memory`);
  }
  assert.deepEqual(
    catalog()
      .filter((step) => step.disruptive !== null)
      .map((step) => step.id),
    ["recovery"],
  );
  const capabilities = Object.fromEntries(catalog().map((step) => [step.id, step.capability]));
  assert.equal(capabilities["lifecycle"], "lifecycle");
  assert.equal(capabilities["ledger"], "ledger");
  assert.equal(capabilities["topology"], null);
});

test("ten validators raise lifecycle's memory and port blocks", () => {
  const normal = catalog().find((step) => step.id === "lifecycle");
  const ten = catalog(true).find((step) => step.id === "lifecycle");
  assert.equal(normal?.memoryMiB, 4200 + 4 * 300);
  assert.equal(ten?.memoryMiB, 4200 + 10 * 300);
  assert.ok((ten?.minutes ?? 0) > (normal?.minutes ?? 0));
});

test("networks have their own names and port ranges, away from each other", () => {
  const ranges = Object.values(NETWORKS).map((network) => ({ name: network.name, range: portRange(network) }));
  assert.equal(new Set(ranges.map((entry) => entry.name)).size, ranges.length);
  for (const a of ranges) for (const b of ranges) if (a !== b) assert.ok(a.range[1] < b.range[0] || b.range[1] < a.range[0], `${a.name} and ${b.name} overlap`);
  assert.deepEqual(
    networksOf(catalog()).map((network) => network.name),
    ["qual-a0", "qual-perm", "qual-hello", "qual-privacy", "qual-hosting", "qual-traffic", "qual-net", "qual-life", "qual-recovery"],
  );
});

test("a step whose file is not written yet says so", () => {
  const fake: Experiment = { id: "E99", title: "Nothing", file: "e99-nothing.qual.ts", asks: "nothing", minutes: 1, extraMemoryMB: 0, downloads: [], env: [] };
  const steps = buildSteps({ experiments: [fake], exists: () => false, tenValidators: false });
  assert.match(steps.find((step) => step.id === "e99")?.missing ?? "", /e99-nothing.qual.ts is not written yet/);
});

test("ids from flags, and selection with --only, --skip, and --resume", () => {
  assert.deepEqual(parseIds(["e15, Lifecycle", "recovery", ""]), ["e15", "lifecycle", "recovery"]);
  assert.deepEqual(parseIds(undefined), []);
  const all = catalog();
  const ids = (selection: { steps: Step[] }): string[] => selection.steps.map((step) => step.id);

  assert.equal(selectSteps(all, { only: [], skip: [], resume: null }).steps.length, all.length);
  assert.deepEqual(ids(selectSteps(all, { only: ["recovery", "runtime"], skip: [], resume: null })), ["runtime", "recovery"], "in catalog order");
  const privacy = selectSteps(all, { only: ["privacy"], skip: [], resume: null });
  assert.deepEqual(ids(privacy), ["prepare", "privacy"], "privacy brings its DAR's step along");
  assert.deepEqual(privacy.added, ["prepare (for privacy)"]);
  assert.deepEqual(ids(selectSteps(all, { only: ["privacy"], skip: ["prepare"], resume: null })), ["privacy"], "unless it is skipped by name");
  const skipped = selectSteps(all, { only: [], skip: ["recovery", "lifecycle"], resume: null });
  assert.ok(!ids(skipped).includes("recovery") && !ids(skipped).includes("lifecycle"));

  const unknown = selectSteps(all, { only: ["nope"], skip: [], resume: null });
  assert.equal(unknown.steps.length, 0);
  assert.match(unknown.problems[0] ?? "", /There is no step "nope". Steps: prepare,/);

  const resume = { planned: ["prepare", "runtime", "privacy", "recovery"], passed: new Set(["prepare", "runtime"]) };
  assert.deepEqual(ids(selectSteps(all, { only: [], skip: [], resume })), ["privacy", "recovery"], "what did not pass, and prepare already passed");
  assert.deepEqual(ids(selectSteps(all, { only: [], skip: ["recovery"], resume })), ["privacy"]);
  assert.deepEqual(ids(selectSteps(all, { only: [], skip: [], resume: { planned: ["runtime"], passed: new Set(["runtime"]) } })), []);
});
