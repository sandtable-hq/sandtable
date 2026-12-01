import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { NodeError, type RenderedLayout } from "@sandtable/model";
import { contributeSv } from "@sandtable/unit-sv";
import { contributeValidator } from "@sandtable/unit-validator";
import { FakeDriver, FakeNodes, contextOf, emptyState, fakeMerged, loadStack, render, runSteps, specOf } from "./fakes.ts";
import { sharedLayout } from "./index.ts";
import { APPLIED_FILE, EFFECTIVE_FILE, waitReadyStep } from "./steps.ts";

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
const secrets = { "bank-a": "secret-a", "bank-b": "secret-b" };

const directories: string[] = [];
after(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function networkDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "st-shared-"));
  directories.push(directory);
  return directory;
}

// The configuration the hosts were last started with, from the layout's marker.
async function appliedHash(dir: string): Promise<string> {
  return (JSON.parse(await readFile(join(dir, APPLIED_FILE), "utf8")) as { configHash: string }).configHash;
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

// A driver whose merged configuration is the one Compose would resolve for `rendered`.
function driverFor(rendered: RenderedLayout, driver = new FakeDriver()): FakeDriver {
  driver.merged = fakeMerged(rendered);
  return driver;
}

test("apply has the steps of PLAN.md section 6.2, in order", () => {
  const steps = sharedLayout.apply();
  assert.deepEqual(
    steps.map((step) => [step.id, step.class]),
    [
      ["shared:write-config", "safe"],
      ["shared:check-config", "safe"],
      ["shared:start-postgres", "safe"],
      ["shared:create-databases", "safe"],
      ["shared:restart-hosts", "disruptive"],
      ["shared:wait-ready", "safe"],
    ],
  );
  assert.ok(steps.every((step) => step.deadlineMs > 0));
  assert.match(steps[4]?.interrupts ?? "", /away for one to two minutes/);
  // The engine gives the restart the class the change costs, so the layout marks it.
  assert.deepEqual(
    steps.filter((step) => step.restartsHosts === true).map((step) => step.id),
    ["shared:restart-hosts"],
  );
});

test("a first start, then the validators, then a run that changes nothing", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const nodes = new FakeNodes();
  const state = emptyState();

  // Phase 1: the SV alone.
  const first = render(spec, stack, {}, dir);
  driverFor(first, driver);
  const acted = await runSteps(sharedLayout.apply(), contextOf(spec, stack, first, driver, nodes, state));
  // The fake's hosts are ready as soon as they start, so the wait's probe finds every node ready
  // with this configuration and it has nothing to wait for.
  assert.deepEqual(acted, ["shared:write-config", "shared:start-postgres", "shared:restart-hosts"]);
  // The engine records what became ready after the last apply step; the layout's steps do not.
  assert.equal(state.ready, null);
  assert.equal(await appliedHash(dir), first.configHash);
  assert.deepEqual(
    driver.calls.filter((call) => call.startsWith("up")),
    ["up st-demo postgres", "up st-demo all"],
  );
  assert.equal(await mode(join(dir, "overlay.yaml")), 0o600);
  assert.equal(await mode(join(dir, "config", first.configHash, "canton", "app.conf")), 0o644);
  assert.equal(await mode(join(dir, EFFECTIVE_FILE)), 0o600);
  assert.equal(await mode(join(dir, APPLIED_FILE)), 0o600);
  for (const file of first.files) assert.equal(await readFile(join(dir, file.path), "utf8"), file.content);

  // Phase 2: one restart with both validators. Their databases are created in the running Postgres.
  const second = render(spec, stack, secrets, dir);
  driverFor(second, driver);
  driver.calls = [];
  const acted2 = await runSteps(sharedLayout.apply(), contextOf(spec, stack, second, driver, nodes, state));
  assert.deepEqual(acted2, ["shared:write-config", "shared:create-databases", "shared:restart-hosts"]);
  for (const database of ["participant-bank-a", "validator-bank-a", "participant-bank-b", "validator-bank-b"]) assert.ok(driver.databases.has(database));
  assert.equal(await appliedHash(dir), second.configHash);
  assert.deepEqual(
    driver.calls.filter((call) => call.startsWith("up")),
    ["up st-demo all"],
  );
  // The configuration that became ready before is kept on disk for a rollback.
  assert.equal(await readFile(join(dir, "config", first.configHash, "canton", "app.conf"), "utf8"), first.files[1]?.content);

  // The same rendering again: every probe finds its effect already there, and nothing starts.
  driver.calls = [];
  assert.deepEqual(await runSteps(sharedLayout.apply(), contextOf(spec, stack, second, driver, nodes, state)), []);
  assert.ok(!driver.calls.some((call) => call.startsWith("up") || call.includes("CREATE")));
});

test("a host that exits fails the wait at once, and a rollback restores the configuration that last became ready", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const nodes = new FakeNodes();
  const state = emptyState();
  const good = render(spec, stack, { "bank-a": "secret-a" }, dir);
  await runSteps(sharedLayout.apply(), contextOf(spec, stack, good, driverFor(good, driver), nodes, state));

  // A validator that cannot onboard takes the Splice process down with it while the hosts start
  // (spike, F15).
  const bad = render(spec, stack, secrets, dir);
  driverFor(bad, driver);
  const steps = sharedLayout.apply();
  const badCtx = contextOf(spec, stack, bad, driver, nodes, state);
  await runSteps(steps.slice(0, 5), badCtx);
  driver.set("splice", { state: "exited", exitCode: 1, health: null });
  nodes.ready.set("bank-b", new NodeError("unreachable", "refused"));
  await assert.rejects(runSteps(steps.slice(5), badCtx), /the shared processes stopped: splice \(exit code 1\)/);
  // Stopped from outside, as when Docker restarts, is said to be that, not a crash.
  driver.set("splice", { state: "exited", exitCode: 143, health: null });
  await assert.rejects(runSteps(steps.slice(5), badCtx), /stopped from outside, not crashed: splice \(exit code 143\)/);
  assert.equal(await waitReadyStep().probe(contextOf(spec, stack, good, driver, nodes, state)), "not-done", "the hosts no longer run the good one");

  // The engine renders the configuration that last became ready and runs the same steps.
  driverFor(good, driver);
  driver.calls = [];
  const acted = await runSteps(sharedLayout.apply(), contextOf(spec, stack, good, driver, nodes, state));
  assert.ok(acted.includes("shared:restart-hosts"));
  assert.equal(await appliedHash(dir), good.configHash);
  assert.equal(await waitReadyStep().probe(contextOf(spec, stack, good, driver, nodes, state)), "done");
  // bank-b's databases were created and are left for an approved removal (spike, F15).
  assert.ok(driver.databases.has("participant-bank-b"));
});

test("waiting names the nodes it still waits for when the deadline passes", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const nodes = new FakeNodes();
  const rendered = render(spec, stack, secrets, dir);
  const ctx = contextOf(spec, stack, rendered, driverFor(rendered, driver), nodes);
  await runSteps(sharedLayout.apply().slice(0, 5), ctx);
  nodes.ready.set("bank-a", false);
  const wait = waitReadyStep(1);
  assert.equal(await wait.probe(ctx), "not-done");
  await assert.rejects(wait.act({ ...ctx, signal: AbortSignal.timeout(30) }), /not ready in time, still waiting for bank-a/);
  assert.equal(ctx.state.ready, null);
  // Once ready, the wait ends; recording what became ready is the engine's.
  nodes.ready.set("bank-a", true);
  await wait.act(ctx);
  assert.equal(await wait.probe(ctx), "done");
  assert.equal(ctx.state.ready, null);
});

test("a rendering with problems is refused before anything is written", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const rendered = render(spec, stack, secrets, dir);
  const broken = { ...rendered, problems: ["host port 21101 is used twice"] };
  await assert.rejects(
    runSteps(sharedLayout.apply(), contextOf(spec, stack, broken, driverFor(rendered, driver), new FakeNodes())),
    /Nothing was written or started:\n {2}- host port 21101/,
  );
  await assert.rejects(stat(join(dir, "overlay.yaml")), /ENOENT/);
  assert.deepEqual(driver.calls, []);
});

test("a merged configuration that breaks a rule stops the change before anything starts", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const rendered = render(spec, stack, secrets, dir);
  const merged = fakeMerged(rendered);
  (merged.services as Record<string, Record<string, unknown>>).canton!.restart = "always";
  driver.merged = merged;
  await assert.rejects(
    runSteps(sharedLayout.apply(), contextOf(spec, stack, rendered, driver, new FakeNodes())),
    /breaks the unit rules. Nothing was started:\n {2}- canton: the restart policy is always/,
  );
  assert.ok(!driver.calls.some((call) => call.startsWith("up")));
});

test("a change to a network or volume definition is refused, because Compose would recreate it", async () => {
  const dir = await networkDir();
  const driver = new FakeDriver();
  const rendered = render(spec, stack, secrets, dir);
  driverFor(rendered, driver);
  const applied = fakeMerged(rendered);
  applied.volumes = { postgres: { name: "st-demo_postgres", labels: { owner: "someone" } } };
  await writeFile(join(dir, EFFECTIVE_FILE), JSON.stringify(applied));
  await assert.rejects(runSteps(sharedLayout.apply(), contextOf(spec, stack, rendered, driver, new FakeNodes())), /recreating a volume deletes its data/);
  assert.ok(!driver.calls.some((call) => call.startsWith("up")));
});

test("release drops a removed validator's databases, and only those", async () => {
  const driver = new FakeDriver();
  driver.set("postgres", { state: "running", health: "healthy" });
  driver.databases.add("participant-bank-a").add("validator-bank-a").add("participant-bank-b");
  const unit = { id: "bank-a", kind: "validator" } as const;
  const contribution = contributeValidator({ unit, spec, stack, portBase: 21100, onboardingSecret: "s" });
  const [drop, ...rest] = sharedLayout.release(unit, contribution);
  assert.ok(drop);
  assert.deepEqual(rest, []);
  assert.equal(drop.class, "destructive");
  assert.match(drop.loses ?? "", /participant-bank-a and validator-bank-a/);
  const ctx = contextOf(spec, stack, null, driver, new FakeNodes());
  assert.deepEqual(await runSteps([drop], ctx), ["bank-a:drop-databases"]);
  assert.ok(!driver.databases.has("participant-bank-a") && !driver.databases.has("validator-bank-a"));
  assert.ok(driver.databases.has("participant-bank-b"));
  assert.deepEqual(await runSteps([drop], ctx), []);
});

test("release has nothing to drop for the SV, and never drops upstream's databases", async () => {
  const sv = { id: "global", kind: "sv" } as const;
  assert.deepEqual(sharedLayout.release(sv, contributeSv({ unit: sv, spec, stack, portBase: 21000, onboardingSecret: null })), []);
  const driver = new FakeDriver();
  driver.set("postgres", { state: "running", health: "healthy" });
  const unit = { id: "bank-a", kind: "validator" } as const;
  const contribution = { ...contributeValidator({ unit, spec, stack, portBase: 21100, onboardingSecret: "s" }), databases: ["scan"] };
  const [drop] = sharedLayout.release(unit, contribution);
  await assert.rejects(drop!.act(contextOf(spec, stack, null, driver, new FakeNodes())), /refusing to drop scan/);
  assert.ok(driver.databases.has("scan"));
});

test("release's probe is unknown, not done, when Postgres does not run", async () => {
  const unit = { id: "bank-a", kind: "validator" } as const;
  const [drop] = sharedLayout.release(unit, contributeValidator({ unit, spec, stack, portBase: 21100, onboardingSecret: "s" }));
  assert.equal(await drop!.probe(contextOf(spec, stack, null, new FakeDriver(), new FakeNodes())), "unknown");
});

test("steps refuse to run without a rendering", async () => {
  await assert.rejects(sharedLayout.apply()[0]!.act(contextOf(spec, stack, null, new FakeDriver(), new FakeNodes())), /need the rendered configuration/);
});

test("a start is refused when Docker's disk is nearly full, and a Postgres that exits says why", async () => {
  const dir = await networkDir();
  const nodes = new FakeNodes();
  const first = render(spec, stack, {}, dir);
  const driver = driverFor(first);
  const services = (driver.merged as { services: Record<string, Record<string, unknown>> }).services;
  if (services["postgres"] !== undefined) services["postgres"]["image"] = "postgres:18-test";

  driver.freeDisk = 12;
  await assert.rejects(
    runSteps(sharedLayout.apply(), contextOf(spec, stack, first, driver, nodes, emptyState())),
    /Docker's disk has 12 MiB free, and starting the network needs at least 1024 MiB.*docker builder prune.*Nothing was started/s,
  );
  assert.ok(driver.calls.includes("df postgres:18-test"), "read with the network's own Postgres image");
  assert.deepEqual(
    driver.calls.filter((call) => call.startsWith("up")),
    [],
    "nothing started",
  );

  // When the free space cannot be read, nothing is refused. A Postgres that exits says its last line.
  driver.freeDisk = null;
  const up = driver.up.bind(driver);
  driver.up = async (project, options) => {
    await up(project, options);
    if (options?.services?.includes("postgres") === true) driver.set("postgres", { state: "exited", exitCode: 1, health: null });
  };
  driver.logLines["fake-postgres"] = ["2026-12-01T20:40:18.908Z mkdir: cannot create directory '/var/lib/postgresql/18': No space left on device", ""];
  await assert.rejects(
    runSteps(sharedLayout.apply(), contextOf(spec, stack, first, driver, nodes, emptyState())),
    /Postgres exited with code 1\. It said: mkdir: cannot create directory '\/var\/lib\/postgresql\/18': No space left on device$/,
  );
});
