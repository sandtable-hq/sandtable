// The daemon end to end without Docker: the real shared layout and unit kinds, the testkit's fake
// runtime driver (with a fake Postgres for psql) and fake node access, linked so nodes answer when
// their hosts run. Everything is driven through the control API over HTTP, as the CLI and the UI
// drive it: plans, approvals, status.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { INCLUDE_SLOT, SERVICES, projectName, sharedLayout, type SharedRecord } from "@sandtable/layout-shared";
import { readJournal } from "@sandtable/store";
import { FakeAdmin, FakeNodeAccess, FakeRuntimeDriver, fakeDar, linkFakes, withAdmin } from "@sandtable/testkit";
import { svKind } from "@sandtable/unit-sv";
import { validatorKind } from "@sandtable/unit-validator";
import { signToken, LOCALNET_AUDIENCE } from "@sandtable/canton-client";
import {
  StackManifestSchema,
  partyHint,
  type ApiErrorBody,
  type ComposeProject,
  type NetworkSnapshot,
  type Lock,
  type NodeAccess,
  type Plan,
  type RuntimeDriver,
  type UnitSnapshot,
} from "@sandtable/model";
import { createDaemon, type Daemon, type DaemonDeps } from "../src/index.ts";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const TOKEN = "e2e-session-token-0123456789abcdef";
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

// ---------------------------------------------------------------------------------------------
// The fake world

// The layout's own record of the configuration last written, read from the files the
// write-config step wrote: overlay.yaml mounts config/<hash>/, next to which layout.json is.
// Synchronous, because the fake driver reads the merged configuration synchronously.
function writtenRecord(dir: string): SharedRecord {
  const overlay = readFileSync(join(dir, "overlay.yaml"), "utf8");
  const hash = /\/config\/([0-9a-f]{8,})\//.exec(overlay)?.[1];
  assert.ok(hash !== undefined, "overlay.yaml names its configuration directory");
  return JSON.parse(readFileSync(join(dir, "config", hash, "layout.json"), "utf8")) as SharedRecord;
}

// What `docker compose config` would resolve for the written configuration: the facts the layout's
// checks read, and each service's fingerprint, so a service is recreated exactly when it changes.
function mergedFor(project: ComposeProject): unknown {
  const record = writtenRecord(project.dir);
  const services: Record<string, unknown> = {};
  for (const name of SERVICES) {
    const ports = (record.services[name]?.ports ?? []).map((entry) => {
      const [hostIp, published, target] = entry.split(":");
      return { mode: "ingress", host_ip: hostIp, target: Number(target), published, protocol: "tcp" };
    });
    const definition: Record<string, unknown> = {
      container_name: `${record.project}-${name}`,
      restart: "no",
      ports,
      labels: {
        "sandtable.layout": "shared",
        "sandtable.dir": record.dir,
        ...(record.instanceId === undefined ? {} : { "sandtable.instance": record.instanceId }),
        "sandtable.fingerprint": record.services[name]?.fingerprint ?? "",
      },
    };
    if (name === "canton" || name === "splice") {
      definition.volumes = [{ type: "bind", source: join(record.dir, "config", record.configHash, name), target: INCLUDE_SLOT, read_only: true, bind: {} }];
      definition.environment = { SV_PROFILE: "on", APP_PROVIDER_PROFILE: "off", APP_USER_PROFILE: "off" };
    }
    // Upstream LocalNet's Postgres limit.
    if (name === "postgres") definition.command = ["postgres", "-c", "max_connections=1000"];
    services[name] = definition;
  }
  return {
    name: record.project,
    services,
    networks: { default: { name: record.project, driver: "bridge", ipam: {} } },
    volumes: { postgres: { name: `${record.project}_postgres` } },
  };
}

interface World {
  name: string;
  dir: string;
  project: string;
  daemon: Daemon;
  driver: FakeRuntimeDriver;
  nodes: FakeNodeAccess;
  databases: Set<string>;
  // Validators whose configuration takes the Splice host down, like one with a secret the SV never
  // issued (spike, F15).
  breaking: Set<string>;
  api<T>(path: string, init?: RequestInit): Promise<T>;
  raw(path: string, init?: RequestInit): Promise<Response>;
  // Stops the daemon the way a killed one leaves things, and starts a new one on the same directory.
  restartDaemon(): Promise<void>;
}

interface WorldOptions {
  // A seed for the preset's spec, and files to put next to it, such as DARs.
  seed?: unknown;
  files?: Record<string, Uint8Array>;
  // Node access as the daemon sees it, built around the fake.
  wrapNodes?: (nodes: FakeNodeAccess) => NodeAccess;
  // Another network's Docker and nodes, as on the same machine.
  share?: Pick<World, "driver" | "nodes" | "databases">;
}

async function world(preset: string, options: WorldOptions = {}): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), `st-e2e-${preset}-`));
  await copyFile(join(repoRoot, "presets", `${preset}.json`), join(dir, "sandtable.json"));
  if (options.seed !== undefined) {
    const written = JSON.parse(await readFile(join(dir, "sandtable.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(dir, "sandtable.json"), `${JSON.stringify({ ...written, seed: options.seed }, null, 2)}\n`);
  }
  for (const [name, bytes] of Object.entries(options.files ?? {})) await writeFile(join(dir, name), bytes);
  const spec = JSON.parse(await readFile(join(dir, "sandtable.json"), "utf8")) as { name: string; stack: string };
  const project = projectName(spec.name);
  const stackText = await readFile(join(repoRoot, "stacks", `${spec.stack}.json`), "utf8");

  // A second network on the same machine shares Docker and the nodes, and starts nothing itself.
  const shared = options.share;
  const driver = shared?.driver ?? new FakeRuntimeDriver();
  if (shared === undefined) driver.setMergedConfig(project, (composeProject: ComposeProject) => mergedFor(composeProject));
  const databases = shared?.databases ?? driver.usePostgres(project).databases;
  const nodes = shared?.nodes ?? new FakeNodeAccess({ sv: "global", synchronizer: "global" });
  const breaking = new Set<string>();
  const onboarded = new Map<string, string>();
  let daemon: Daemon | null = null;

  // When the Splice host starts with a configuration, each validator app in it onboards with the
  // secret state holds for it. A unit added again after its removal is a new participant.
  const onSpliceStarted = async (composeProject: ComposeProject): Promise<void> => {
    const record = writtenRecord(composeProject.dir);
    const state = daemon?.network?.engine.state;
    const validators = record.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
    if (validators.some((id) => breaking.has(id))) {
      driver.exitContainer(`${project}-splice`, 1);
      return;
    }
    for (const id of validators) {
      const unit = state?.units[id];
      const secret = unit?.onboardingSecret?.value;
      if (unit === undefined || secret === undefined) throw new Error(`${id} runs without an onboarding secret in state`);
      if (onboarded.has(id) && onboarded.get(id) !== unit.instanceId) nodes.removeParticipant(id);
      const result = nodes.startValidator(id, secret);
      assert.ok(result.onboarded, `${id} onboards: ${result.reason}`);
      onboarded.set(id, unit.instanceId);
    }
    for (const id of nodes.units()) {
      if (id === nodes.svUnit || validators.includes(id)) continue;
      nodes.setParticipantStatus(id, "down");
      nodes.setValidatorAppStatus(id, "down");
    }
  };
  const pending: Promise<void>[] = [];
  if (shared === undefined) {
    linkFakes(driver, nodes, {
      project,
      canton: `${project}-canton`,
      splice: `${project}-splice`,
      onSpliceStarted: (composeProject) => {
        pending.push(onSpliceStarted(composeProject));
      },
    });
    // Upstream's images have health checks; the fake containers report healthy once started.
    driver.onUp((_project, started) => {
      for (const container of started) if (driver.container(container)?.state === "running") driver.setHealth(container, "healthy");
    });
  }

  const deps: DaemonDeps = {
    root: dir,
    layout: sharedLayout,
    kinds: { sv: svKind, validator: validatorKind },
    driver: withOnboarding(driver, pending),
    nodes: options.wrapNodes?.(nodes) ?? nodes,
    tokens: { audience: LOCALNET_AUDIENCE, token: (user) => signToken(user) },
    stack: async () => ({ manifest: StackManifestSchema.parse(JSON.parse(stackText)), sha256: "a".repeat(64) }),
    upstreamDir: () => join(dir, ".sandtable", "cache", "upstream", spec.stack),
    webDist: null,
    token: TOKEN,
    network: { engine: { probeTimeoutMs: 5_000 }, publishDelayMs: 1 },
    log: () => undefined,
  };
  let current = createDaemon(deps);
  daemon = current;
  let url = (await current.start()).url;
  cleanups.push(async () => {
    await current.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const raw = (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${url}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...(init.headers as Record<string, string>) },
    });
  const w: World = {
    name: spec.name,
    dir,
    project,
    daemon: current,
    driver,
    nodes,
    databases,
    breaking,
    raw,
    api: async <T>(path: string, init?: RequestInit): Promise<T> => {
      const response = await raw(path, init);
      const body = (await response.json()) as T;
      if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(body)}`);
      return body;
    },
    restartDaemon: async () => {
      await current.stop();
      current = createDaemon(deps);
      daemon = current;
      w.daemon = current;
      url = (await current.start()).url;
    },
  };
  return w;
}

// The fake driver, with `up` returning only once the onboarding a Splice start triggered is done.
function withOnboarding(driver: RuntimeDriver, pending: Promise<void>[]): RuntimeDriver {
  return {
    preflight: (input, options) => driver.preflight(input, options),
    mergedConfig: (project, options) => driver.mergedConfig(project, options),
    up: async (project, options) => {
      await driver.up(project, options);
      await Promise.all(pending.splice(0));
    },
    stop: (project, options) => driver.stop(project, options),
    down: (project, options) => driver.down(project, options),
    snapshot: (project, options) => driver.snapshot(project, options),
    stats: (project, options) => driver.stats(project, options),
    exec: (container, argv, options) => driver.exec(container, argv, options),
    logs: (container, options) => driver.logs(container, options),
    imageDigests: (images, options) => driver.imageDigests(images, options),
    listProjects: (prefix, options) => driver.listProjects(prefix, options),
  };
}

// ---------------------------------------------------------------------------------------------
// Driving it as a client

const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function settled(w: World, id: string): Promise<Plan> {
  for (let i = 0; i < 2000; i++) {
    const plan = await w.api<Plan>(`/api/plans/${id}`);
    const next = plan.steps.find((step) => step.state !== "done");
    const blocked = plan.state === "awaiting-approval" && next !== undefined && (next.state === "awaiting-approval" || next.state === "uncertain");
    if (blocked || plan.state === "done" || plan.state === "failed" || plan.state === "cancelled") return plan;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`plan ${id} did not settle`);
}

async function approveAll(w: World, plan: Plan): Promise<Plan> {
  const waiting = (await settled(w, plan.id)).steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);
  if (waiting.length > 0) await w.api(`/api/plans/${plan.id}/approve`, post({ specRevision: plan.specRevision, steps: waiting }));
  return settled(w, plan.id);
}

async function change(w: World, changes: unknown[]): Promise<Plan> {
  const snapshot = await w.api<NetworkSnapshot>("/api/network");
  return w.api<Plan>("/api/network/changes", post({ baseRevision: snapshot.specRevision, changes }));
}

const unitOf = (snapshot: NetworkSnapshot, id: string): UnitSnapshot => {
  const unit = snapshot.units.find((item) => item.id === id);
  assert.ok(unit !== undefined, `${id} is in the snapshot`);
  return unit;
};

const recreations = (w: World, host: string): number => w.driver.effectLog().filter((effect) => effect === `recreated ${w.project}-${host}`).length;

// ---------------------------------------------------------------------------------------------
// The scenario, on each preset

async function scenario(preset: string, park: string, remove: string): Promise<void> {
  const w = await world(preset);
  const spec = JSON.parse(await readFile(join(w.dir, "sandtable.json"), "utf8")) as { validators: { id: string }[] };
  const validators = spec.validators.map((unit) => unit.id);

  // A first start: the SV joins and settles before any validator prepares, because issuing an
  // onboarding secret needs a running SV. The validators then join with one restart.
  const plan = await w.api<Plan>("/api/plans/from-spec", post());
  assert.equal(plan.title, `Create network ${w.name}`);
  const ids = plan.steps.map((step) => step.id);
  const svSettled = ids.indexOf("global:create-reader-user");
  const firstSecret = ids.findIndex((id) => id.endsWith(":issue-onboarding-secret"));
  assert.ok(svSettled !== -1 && firstSecret > svSettled, `the SV settles first: ${ids.join(", ")}`);
  assert.deepEqual(
    plan.steps.filter((step) => step.class !== "safe").map((step) => [step.id, step.class]),
    [["apply-2/shared:restart-hosts", "disruptive"]],
    "one restart needs approval: the one that adds the validators",
  );
  assert.equal(plan.restart?.stepId, "apply-2/shared:restart-hosts");
  assert.ok(plan.memory !== null && plan.memory.afterMiB >= 4200 + 300 * validators.length);

  const waiting = await settled(w, plan.id);
  assert.equal(waiting.state, "awaiting-approval", JSON.stringify(waiting.steps.filter((step) => step.state === "failed")));
  const sv = unitOf(await w.api<NetworkSnapshot>("/api/network"), "global");
  assert.equal(sv.status, "running", "the SV runs before the validators are approved");
  assert.ok(sv.participantId?.startsWith("global::"));
  assert.equal(w.nodes.issuedSecrets().length, validators.length, "every validator has its secret before the restart");

  const done = await approveAll(w, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps.filter((step) => step.state !== "done")));
  assert.equal(recreations(w, "splice"), 1, "one restart of the Splice host for the validators");
  assert.equal(recreations(w, "canton"), 1, "one restart of the Canton host for the validators");

  const up = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(up.appliedSpecRevision, up.specRevision);
  assert.deepEqual(
    up.hosts.map((host) => [host.name, host.status]),
    [
      ["postgres", "running"],
      ["canton", "running"],
      ["splice", "running"],
    ],
  );
  for (const unit of up.units) {
    assert.equal(unit.status, "running", `${unit.id}: ${unit.statusDetail ?? ""}`);
    assert.equal(unit.activity, null);
    assert.ok(unit.participantId?.startsWith(unit.kind === "sv" ? "global::" : `${unit.id}::`), `${unit.id} has its own participant`);
    assert.ok(unit.operatorParty !== null, `${unit.id} has an operator party`);
    if (unit.kind === "validator") assert.ok(unit.operatorParty.startsWith(`${partyHint(unit.id)}::`));
    assert.ok(unit.endpoints.some((endpoint) => endpoint.name === "json-api" && endpoint.address.startsWith("http://127.0.0.1:")));
  }
  assert.ok(
    up.links.every((link) => link.state === "connected"),
    JSON.stringify(up.links),
  );
  for (const id of validators) assert.ok(w.databases.has(`participant-${id}`), `${id}'s databases exist`);

  // The same spec again changes nothing.
  const again = await w.api<Plan>("/api/plans/from-spec", post());
  assert.equal(again.state, "done");
  assert.deepEqual(again.steps, []);

  // Park one validator: it leaves the running configuration, keeping its data and identity.
  const before = unitOf(up, park);
  const parking = await approveAll(w, await change(w, [{ op: "set-intent", id: park, intent: "stopped" }]));
  assert.equal(parking.state, "done", JSON.stringify(parking.steps));
  const parked = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(unitOf(parked, park).status, "stopped");
  assert.equal(unitOf(parked, park).intent, "stopped");
  assert.equal(parked.hosts.find((host) => host.name === "canton")?.units.includes(park), false);
  assert.ok(parked.units.filter((unit) => unit.id !== park).every((unit) => unit.status === "running"));
  assert.ok(w.databases.has(`participant-${park}`), "a parked validator keeps its databases");

  // Bring it back: the same participant and operator party.
  const back = await approveAll(w, await change(w, [{ op: "set-intent", id: park, intent: "running" }]));
  assert.equal(back.state, "done", JSON.stringify(back.steps));
  const returned = unitOf(await w.api<NetworkSnapshot>("/api/network"), park);
  assert.equal(returned.status, "running");
  assert.equal(returned.participantId, before.participantId);
  assert.equal(returned.operatorParty, before.operatorParty);

  // Remove one: nothing happens until its destructive steps are approved. Then it is only departed.
  const removed = unitOf(await w.api<NetworkSnapshot>("/api/network"), remove);
  const removal = await change(w, [{ op: "remove-unit", id: remove }]);
  const destructive = removal.steps.filter((step) => step.class === "destructive");
  assert.deepEqual(
    destructive.map((step) => step.id),
    [`${remove}:condemn`, `${remove}:drop-databases`, `${remove}:depart`],
  );
  assert.ok(destructive.every((step) => step.state === "awaiting-approval" && step.loses !== null));
  const held = await settled(w, removal.id);
  assert.equal(held.state, "awaiting-approval");
  assert.ok(w.databases.has(`participant-${remove}`), "nothing is dropped before approval");
  assert.equal(unitOf(await w.api<NetworkSnapshot>("/api/network"), remove).status, "orphaned");
  const removedDone = await approveAll(w, removal);
  assert.equal(removedDone.state, "done", JSON.stringify(removedDone.steps));
  const gone = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(
    gone.units.some((unit) => unit.id === remove),
    false,
  );
  assert.deepEqual(
    gone.departed.map((unit) => [unit.id, unit.participantId]),
    [[remove, removed.participantId]],
  );
  assert.ok(!w.databases.has(`participant-${remove}`) && !w.databases.has(`validator-${remove}`), "its databases are dropped");
  assert.ok(gone.units.every((unit) => unit.status === "running"));

  // A new validator that takes the Splice host down is rolled back, and condemned.
  const readyBefore = w.daemon.network?.engine.state?.ready?.configHash;
  w.breaking.add("broken-1");
  const failing = await approveAll(w, await change(w, [{ op: "add-validator", id: "broken-1" }]));
  assert.equal(failing.state, "failed");
  const failed = failing.steps.find((step) => step.state === "failed");
  assert.ok(failed?.id.startsWith("apply/"), JSON.stringify(failed));
  assert.match(failed?.detail ?? "", /Rolled back to configuration/);
  assert.match(failed?.detail ?? "", /broken-1 was condemned/);
  assert.equal(w.daemon.network?.engine.state?.ready?.configHash, readyBefore);
  const journal = await readJournal(join(w.dir, ".sandtable", w.name, "journal.jsonl"));
  assert.ok(journal.entries.some((entry) => entry.event === "rolled-back" && entry.toConfigHash === readyBefore));
  const after = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(unitOf(after, "broken-1").status, "failed");
  assert.ok(
    after.units.filter((unit) => unit.id !== "broken-1").every((unit) => unit.status === "running"),
    JSON.stringify(after.units.map((unit) => [unit.id, unit.status])),
  );
  assert.ok(after.hosts.every((host) => host.status === "running"));

  // The condemned instance goes with an approved removal; then the id can join again.
  w.breaking.delete("broken-1");
  const cleanup = await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()));
  assert.equal(cleanup.state, "done", JSON.stringify(cleanup.steps));
  assert.deepEqual(cleanup.removes, ["broken-1"]);
  const rejoin = await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()));
  assert.equal(rejoin.state, "done", JSON.stringify(rejoin.steps));
  assert.equal(unitOf(await w.api<NetworkSnapshot>("/api/network"), "broken-1").status, "running");

  // Every API answer kept to the model's error body on the way.
  const missing = await w.raw("/api/plans/plan-none");
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as ApiErrorBody).error.code, "not-found");
}

test("minimal: first start, park, bring back, remove, and a rolled-back validator", async () => {
  await scenario("minimal", "validator-1", "validator-1");
});

test("ten-validators: the same, with ten validators joining in one restart", async () => {
  await scenario("ten-validators", "validator-4", "validator-7");
});

test("a daemon stopped in the middle of a restart resumes the same plan when it starts again", async () => {
  const w = await world("minimal");
  assert.equal((await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()))).state, "done");

  // The next `up` hangs, as Compose does while it recreates the hosts. The daemon stops meanwhile.
  w.driver.holdNextUp(w.project);
  const plan = await change(w, [{ op: "add-validator", id: "late-1" }]);
  await settled(w, plan.id);
  await w.api(`/api/plans/${plan.id}/approve`, post({ specRevision: plan.specRevision, steps: ["apply/shared:restart-hosts"] }));
  for (let i = 0; i < 1000; i++) {
    const current = await w.api<Plan>(`/api/plans/${plan.id}`);
    if (current.steps.find((step) => step.id === "apply/shared:restart-hosts")?.state === "running") break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const restarting = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(unitOf(restarting, "validator-1").activity, "restarting");
  await w.restartDaemon();

  // The new daemon probes the interrupted restart again, finishes it, and the plan is done.
  const resumed = await settled(w, plan.id);
  assert.equal(resumed.id, plan.id);
  assert.equal(resumed.state, "done", JSON.stringify(resumed.steps.filter((step) => step.state !== "done")));
  const after = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(unitOf(after, "late-1").status, "running");
  assert.ok(after.units.every((unit) => unit.status === "running" && unit.activity === null));
  assert.equal(w.nodes.issuedSecrets().length, 2, "the secret issued before the stop was kept and used");
  const journal = await readJournal(join(w.dir, ".sandtable", w.name, "journal.jsonl"));
  const started = journal.entries.filter((entry) => entry.event === "step-started" && entry.stepId === "apply/shared:restart-hosts");
  assert.equal(started.length, 2, "the restart was journaled as started before the stop and again after");
});

test("down while a first start starts the shared processes: the start stops after that step, and down stops every container, though nothing became ready", async () => {
  const w = await world("minimal");
  // The first `up` of a first start is Postgres alone. The next one, which starts the shared
  // processes, hangs as Compose does while Canton becomes healthy.
  let release: (() => void) | null = null;
  w.driver.onUp(() => {
    release ??= w.driver.holdNextUp(w.project);
  });
  const start = await w.api<Plan>("/api/plans/from-spec", post());
  const stepOf = async (plan: string, step: string): Promise<Plan["steps"][number] | undefined> =>
    (await w.api<Plan>(`/api/plans/${plan}`)).steps.find((item) => item.id === step);
  for (let i = 0; i < 1000 && (await stepOf(start.id, "apply-1/shared:restart-hosts"))?.state !== "running"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal((await stepOf(start.id, "apply-1/shared:restart-hosts"))?.state, "running");

  // `sandtable down`: every unit in the spec, the validator not created yet included. It waits for
  // the start of the shared processes to finish instead of failing as busy.
  const snapshot = await w.api<NetworkSnapshot>("/api/network");
  const ids = snapshot.units.filter((unit) => unit.inSpec).map((unit) => unit.id);
  const downing = w.api<Plan>(
    "/api/network/changes",
    post({ baseRevision: snapshot.specRevision, changes: ids.map((id) => ({ op: "set-intent", id, intent: "stopped" })) }),
  );
  for (let i = 0; i < 1000 && !/cancel requested/.test((await stepOf(start.id, "apply-1/shared:restart-hosts"))?.detail ?? ""); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.match((await stepOf(start.id, "apply-1/shared:restart-hosts"))?.detail ?? "", /cancel requested/);
  assert.ok(release !== null);
  (release as () => void)();
  const down = await downing;

  const cancelled = await w.api<Plan>(`/api/plans/${start.id}`);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.steps.find((step) => step.id === "apply-1/shared:wait-ready")?.state, "cancelled");
  assert.equal(w.daemon.network?.engine.state?.ready, null, "nothing became ready");
  assert.ok(
    w.driver.containers(w.project).some((container) => container.state === "running"),
    "the cancelled start left the shared processes running",
  );
  const stray = await w.api<NetworkSnapshot>("/api/network");
  assert.deepEqual(unitOf(stray, "validator-1").status, "absent");

  assert.equal(down.title, "Stop the network");
  assert.deepEqual(
    down.steps.map((step) => [step.id, step.class]),
    [
      ["global:intent", "disruptive"],
      ["network/stop", "disruptive"],
    ],
  );
  const done = await approveAll(w, down);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.deepEqual(
    w.driver
      .containers(w.project)
      .filter((container) => container.state === "running")
      .map((container) => container.name),
    [],
    "every container of the network stopped, Postgres and the web UIs included",
  );

  const stopped = await w.api<NetworkSnapshot>("/api/network");
  assert.deepEqual(
    stopped.hosts.map((host) => [host.name, host.status]),
    [
      ["postgres", "stopped"],
      ["canton", "stopped"],
      ["splice", "stopped"],
    ],
  );
  assert.deepEqual([unitOf(stopped, "global").status, unitOf(stopped, "global").statusDetail], ["stopped", "the network is stopped"]);
  assert.equal(
    (
      await change(
        w,
        ids.map((id) => ({ op: "set-intent", id, intent: "stopped" })),
      )
    ).steps.length,
    0,
    "a second down has nothing to do",
  );

  // Up again starts it from the beginning: the SV, then the validator.
  const up = await approveAll(
    w,
    await change(
      w,
      ids.map((id) => ({ op: "set-intent", id, intent: "running" })),
    ),
  );
  assert.equal(up.state, "done", JSON.stringify(up.steps.filter((step) => step.state !== "done")));
  const running = await w.api<NetworkSnapshot>("/api/network");
  assert.ok(
    running.units.every((unit) => unit.status === "running"),
    JSON.stringify(running.units.map((unit) => [unit.id, unit.status, unit.statusDetail])),
  );
});

const PACKAGE = "c".repeat(64);
const SEED = {
  parties: [
    { alias: "alice", on: "validator-1" },
    { alias: "bob", on: "validator-1" },
  ],
  users: [{ id: "alice-app", on: "validator-1", rights: [{ actAs: "alice" }] }],
  dars: [{ path: "./app-1.0.0.dar", on: ["validator-1"] }],
};

test("minimal with a seed: parties, a user, and a DAR; a rerun changes nothing; a daemon stopped mid-seed resumes without duplicates", async () => {
  const dar = fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE });
  // Allocating a party whose hint is held hangs after the node has allocated it, as if the daemon
  // died before it saved what it learned.
  let holdHint: string | null = null;
  let held = false;
  const w = await world("minimal", {
    seed: SEED,
    files: { "app-1.0.0.dar": dar },
    wrapNodes: (fake) => ({
      ledger: (unit, actor) => {
        const api = fake.ledger(unit, actor);
        return {
          ...api,
          allocateParty: async (input) => {
            const party = await api.allocateParty(input);
            if (input.hint === holdHint) {
              held = true;
              await new Promise(() => undefined);
            }
            return party;
          },
        };
      },
      validatorApp: (unit) => fake.validatorApp(unit),
      svApp: () => fake.svApp(),
      scan: () => fake.scan(),
    }),
  });
  w.nodes.registerDar(dar, [{ packageId: PACKAGE, name: "app", version: "1.0.0" }]);

  // The first start seeds once validator-1 has joined: its parties, their hosting, then its user,
  // then its DAR.
  const plan = await w.api<Plan>("/api/plans/from-spec", post());
  const ids = plan.steps.map((step) => step.id);
  assert.deepEqual(ids.slice(-4), ["validator-1:seed-parties", "validator-1:seed-hosting", "validator-1:seed-users", "validator-1:seed-dars"]);
  assert.ok(ids.indexOf("validator-1:seed-parties") > ids.indexOf("validator-1:create-reader-user"));
  assert.ok(plan.steps.filter((step) => step.id.includes(":seed-")).every((step) => step.class === "safe"));
  const done = await approveAll(w, plan);
  assert.equal(done.state, "done", JSON.stringify(done.steps.filter((step) => step.state !== "done")));

  const unit = w.daemon.network?.engine.state?.units["validator-1"];
  const alice = unit?.parties["alice"];
  const bob = unit?.parties["bob"];
  assert.ok(alice?.startsWith("alice::") && bob?.startsWith("bob::"));
  // The DAR's key is its path as the spec writes it, relative to the spec's folder.
  assert.deepEqual(Object.keys(unit?.seed ?? {}).sort(), ["dar:./app-1.0.0.dar", "party:alice", "party:bob", "user:alice-app"].sort());
  assert.ok(Object.values(unit?.seed ?? {}).every((entry) => entry.status === "done"));
  const ledger = w.nodes.ledger("validator-1", { userId: "ledger-api-user" });
  assert.deepEqual(await ledger.rights("alice-app"), [{ kind: "actAs", party: alice }]);
  assert.ok((await ledger.packages()).some((ref) => ref.packageId === PACKAGE));
  assert.ok(
    (await ledger.vetting()).some((entry) => entry.participantId.startsWith("validator-1::") && entry.packages.some((ref) => ref.packageId === PACKAGE)),
  );
  const lock = JSON.parse(await readFile(join(w.dir, "sandtable.lock.json"), "utf8")) as Lock;
  assert.deepEqual(lock.dars, { "./app-1.0.0.dar": { sha256: createHash("sha256").update(dar).digest("hex"), mainPackageId: PACKAGE } });
  const env = await w.api<{ units: { id: string; parties: Record<string, string> }[] }>("/api/env");
  assert.deepEqual(env.units.find((item) => item.id === "validator-1")?.parties, { alice, bob });

  // Running the same spec again changes nothing.
  const again = await w.api<Plan>("/api/plans/from-spec", post());
  assert.equal(again.state, "done");
  assert.deepEqual(again.steps, []);

  // A party and a user added by hand. The daemon stops right after the node allocated the party.
  const written = JSON.parse(await readFile(join(w.dir, "sandtable.json"), "utf8")) as { seed: typeof SEED };
  written.seed.parties.push({ alias: "carol", on: "validator-1" });
  written.seed.users.push({ id: "carol-app", on: "validator-1", rights: [{ actAs: "carol" }] });
  await writeFile(join(w.dir, "sandtable.json"), JSON.stringify(written, null, 2));
  holdHint = "carol";
  const more = await w.api<Plan>("/api/plans/from-spec", post());
  assert.equal(more.title, "Seed validator-1");
  for (let i = 0; i < 1000 && !held; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(held, "the allocation of carol was reached");
  holdHint = null;
  await w.restartDaemon();

  const resumed = await settled(w, more.id);
  assert.equal(resumed.state, "done", JSON.stringify(resumed.steps.filter((step) => step.state !== "done")));
  const carols = w.nodes.partiesOn("validator-1").filter((party) => party.startsWith("carol::"));
  assert.equal(carols.length, 1, "one carol, allocated before the stop and found after it");
  assert.equal(w.daemon.network?.engine.state?.units["validator-1"]?.parties["carol"], carols[0]);
  assert.deepEqual(await ledger.rights("carol-app"), [{ kind: "actAs", party: carols[0] }]);
  assert.equal(w.nodes.partiesOn("validator-1").filter((party) => party.startsWith("alice::")).length, 1);
  const journal = await readJournal(join(w.dir, ".sandtable", w.name, "journal.jsonl"));
  const started = journal.entries.filter((entry) => entry.event === "step-started" && entry.stepId === "validator-1:seed-parties");
  assert.equal(started.length, 3, "seeded at the first start, then before and after the stop");

  // A rebuilt DAR is uploaded again, and the lock follows it.
  const rebuilt = fakeDar({ name: "app", version: "1.0.0", packageId: PACKAGE, build: "2" });
  await writeFile(join(w.dir, "app-1.0.0.dar"), rebuilt);
  const upload = await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()));
  assert.equal(upload.state, "done");
  const relocked = JSON.parse(await readFile(join(w.dir, "sandtable.lock.json"), "utf8")) as Lock;
  assert.equal(relocked.dars["./app-1.0.0.dar"]?.sha256, createHash("sha256").update(rebuilt).digest("hex"));
});

test("a network never takes over the Compose project of another network with the same name", async () => {
  const first = await world("minimal");
  assert.equal((await approveAll(first, await first.api<Plan>("/api/plans/from-spec", post()))).state, "done");
  const containers = first.driver.containers(first.project).length;

  // Another folder with a spec of the same name, on the same machine.
  const second = await world("minimal", { share: first });
  const refused = await second.raw("/api/plans/from-spec", post());
  assert.equal(refused.status, 422);
  const body = (await refused.json()) as ApiErrorBody;
  assert.equal(body.error.code, "invalid-spec");
  const details = JSON.stringify(body.error.details);
  assert.ok(details.includes(`Compose project ${first.project} already has ${containers} containers`), details);
  assert.ok(details.includes(join(first.dir, ".sandtable", "minimal")), details);
  assert.equal(first.driver.effectLog().filter((effect) => effect.startsWith("recreated")).length, 2, "nothing of the first network was touched");

  // The first network's own state deleted: its folder cannot prove the containers are its own.
  await rm(join(first.dir, ".sandtable", "minimal"), { recursive: true, force: true });
  await first.restartDaemon();
  const orphaned = await first.raw("/api/plans/from-spec", post());
  assert.equal(orphaned.status, 422);
  assert.match(JSON.stringify(((await orphaned.json()) as ApiErrorBody).error.details), /no state that says they are its own/);
  assert.ok(first.databases.has("participant-validator-1"), "its data is still there");
});

test("a host that crashes is started again by a plan, shown like any other", async () => {
  const w = await world("minimal");
  assert.equal((await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()))).state, "done");
  w.driver.exitContainer(`${w.project}-canton`, 137);
  const down = await w.api<NetworkSnapshot>("/api/network");
  assert.equal(down.hosts.find((host) => host.name === "canton")?.status, "interrupted");

  const plan = await w.daemon.network?.supervise();
  assert.ok(plan !== null && plan !== undefined);
  assert.match(plan.title, /after a crash: canton exited with code 137/);
  const done = await settled(w, plan.id);
  assert.equal(done.state, "done", JSON.stringify(done.steps.filter((step) => step.state !== "done")));
  assert.ok(
    (await w.api<Plan[]>("/api/plans")).some((item) => item.id === plan.id),
    "listed with the other plans",
  );
  const up = await w.api<NetworkSnapshot>("/api/network");
  assert.ok(up.hosts.every((host) => host.status === "running"));
  assert.ok(up.units.every((unit) => unit.status === "running"));
});

test("a validator taken offline over the Admin API: nothing restarts, status comes from its connections, and a restart is followed by disconnecting it again", async () => {
  // The Admin API next to the fake nodes: the validator's participant, registered with the sv's
  // synchronizer. When the Canton host starts, the participant connects again by itself.
  const admin = new FakeAdmin();
  admin.addNode("validator-1", "participant");
  admin.register("validator-1", { alias: "global", synchronizerId: "global::1220aa" });
  const w = await world("minimal", { wrapNodes: (nodes) => withAdmin(nodes, admin) });
  w.driver.onUp((_project, started) => {
    if (started.includes(`${w.project}-canton`)) admin.restartParticipant("validator-1");
  });
  assert.equal((await approveAll(w, await w.api<Plan>("/api/plans/from-spec", post()))).state, "done");
  const connected = (): boolean => admin.connectionsOf("validator-1").some((connection) => connection.connected);
  assert.ok(connected());
  const restarts = recreations(w, "canton");

  const offline = await change(w, [{ op: "set-intent", id: "validator-1", intent: "offline" }]);
  assert.equal(offline.title, "Take validator-1 offline");
  assert.deepEqual(
    offline.steps.map((step) => [step.id, step.class]),
    [
      ["validator-1:intent", "safe"],
      ["validator-1:disconnect", "safe"],
    ],
  );
  assert.match(offline.steps[1]?.interrupts ?? "", /stops seeing and confirming transactions, and its apps get errors/);
  const done = await settled(w, offline.id);
  assert.equal(done.state, "done", JSON.stringify(done.steps));
  assert.equal(connected(), false);
  assert.equal(recreations(w, "canton"), restarts, "no restart");
  const down = await w.api<NetworkSnapshot>("/api/network");
  const unit = unitOf(down, "validator-1");
  assert.deepEqual([unit.status, unit.intent], ["stopped", "offline"]);
  assert.match(unit.statusDetail ?? "", /^offline: its participant is disconnected/);
  assert.equal(down.links.find((link) => link.from === "validator-1")?.state, "disconnected");
  assert.ok(
    down.hosts.every((host) => host.status === "running"),
    "its hosts keep running",
  );

  // The sv unit cannot go offline.
  const refused = await w.raw(
    "/api/network/changes",
    post({ baseRevision: down.specRevision, changes: [{ op: "set-intent", id: "global", intent: "offline" }] }),
  );
  assert.equal(refused.status, 400);
  assert.match(((await refused.json()) as ApiErrorBody).error.message, /sv unit, which cannot be taken offline/);

  // A crash restarts the hosts, which connects the participant again; the recovery plan disconnects it.
  w.driver.exitContainer(`${w.project}-canton`, 137);
  const recovery = await w.daemon.network?.supervise();
  assert.ok(recovery !== null && recovery !== undefined);
  assert.ok(recovery.steps.some((step) => step.id === "validator-1:disconnect"));
  assert.equal((await settled(w, recovery.id)).state, "done");
  assert.equal(connected(), false, "disconnected again after the restart");
  assert.equal(unitOf(await w.api<NetworkSnapshot>("/api/network"), "validator-1").status, "stopped");

  // Online again, without a restart.
  const before = recreations(w, "canton");
  const online = await change(w, [{ op: "set-intent", id: "validator-1", intent: "running" }]);
  assert.equal(online.title, "Bring validator-1 online");
  assert.equal((await settled(w, online.id)).state, "done");
  assert.ok(connected());
  assert.equal(recreations(w, "canton"), before);
  const up = await w.api<NetworkSnapshot>("/api/network");
  assert.deepEqual([unitOf(up, "validator-1").status, unitOf(up, "validator-1").intent], ["running", "running"]);
});
