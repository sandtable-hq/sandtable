// Experiment E12 (PLAN.md section 18): every validator generated, in the shared layout.
//
// Brings a network to what one description file says: upstream LocalNet's SV, with both of
// upstream's validator roles off, plus one generated validator per id in the description.
// A first start runs in two phases, because validators need onboarding secrets from a
// running SV. Running it again with the same description should change nothing.
//
//   node e2e/spike/e12-shared.ts [description.json]          bring the network to the description
//   node e2e/spike/e12-shared.ts [description.json] --stop   stop it, keeping data
//   node e2e/spike/e12-shared.ts [description.json] --down   remove it and its data
//
// A validator listed under "parked" is taken out of the running configuration and keeps its
// databases. A validator that disappears from the description entirely is removed, which drops
// its databases, so the driver refuses until it is approved: --approve-removal <id,...>.
//
// Testing hooks for E4: --crash <point> stops the driver, or kills a shared host, at a named
// point, as a crash would. --deadline <seconds> limits the wait for readiness.
//
// The description defaults to e2e/spike/networks/e12.json.

import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { compose, composeAll, containerStats, effectiveConfig, jvmMemory, snapshot, toMiB, type ContainerRun } from "./lib/compose.ts";
import { repoRoot, resultsDir, workDir } from "./lib/paths.ts";
import { http, sleep } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import {
  ADMIN_USER,
  AUDIENCE,
  assignBlocks,
  checkSharedEffective,
  estimateMiB,
  renderShared,
  validateDescription,
  validateRendered,
  type RenderedShared,
  type SharedDescription,
} from "./lib/shared.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { hs256Token } from "./lib/token.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    stop: { type: "boolean", default: false },
    down: { type: "boolean", default: false },
    crash: { type: "string" },
    "approve-removal": { type: "string" },
    deadline: { type: "string", default: "900" },
    stack: { type: "string", default: "splice-0.10.3" },
  },
});

const descriptionPath = positionals[0] ?? join(repoRoot, "e2e", "spike", "networks", "e12.json");
const description = JSON.parse(await readFile(descriptionPath, "utf8")) as SharedDescription;
const descriptionProblems = validateDescription(description);
if (descriptionProblems.length > 0) {
  console.error(`${descriptionPath} is not a valid description:`);
  for (const problem of descriptionProblems) console.error(`  - ${problem}`);
  process.exit(1);
}

const stack = await readManifest(values.stack);
await ensureUpstream(stack);
const project = `wb-${description.network}`;
const networkDir = join(workDir, "spike", "shared", description.network);
const base = (port: number): string => `http://127.0.0.1:${port}`;
const deadlineMs = Number(values.deadline) * 1000;

// A testing hook: stops the driver as a crash would, so nothing after this point runs.
function crashPoint(name: string): void {
  if (values.crash !== name) return;
  console.log(`CRASH at ${name}`);
  process.exit(137);
}

// ---------------------------------------------------------------------------------------
// State: port blocks, issued secrets, and the configuration that last became ready.

interface State {
  blocks: Record<string, number>;
  secrets: Record<string, { secret: string; issuedAt: string }>;
  applied?: { hash: string; included: string[]; at: string };
}

const statePath = join(networkDir, "state.json");

async function loadState(): Promise<State> {
  try {
    return JSON.parse(await readFile(statePath, "utf8")) as State;
  } catch {
    return { blocks: {}, secrets: {} };
  }
}

async function saveState(state: State): Promise<void> {
  await mkdir(networkDir, { recursive: true });
  const temporary = `${statePath}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, statePath);
}

const state = await loadState();

// Removal is destructive: it drops the validator's databases. Nothing happens until each
// removal is approved by id.
const kept = new Set([...description.validators, ...(description.parked ?? [])]);
const known = new Set([...Object.keys(state.blocks), ...Object.keys(state.secrets), ...(state.applied?.included ?? [])]);
const removed = [...known].filter((id) => !kept.has(id));
const approved = new Set((values["approve-removal"] ?? "").split(",").filter(Boolean));
const unapproved = removed.filter((id) => !approved.has(id));
if (unapproved.length > 0 && !values.stop && !values.down) {
  console.error(`removing ${unapproved.join(", ")} drops their databases and cannot be undone. Nothing was changed.`);
  console.error(`run again with --approve-removal ${unapproved.join(",")} to remove them, or list them under "parked" to keep their data`);
  process.exit(3);
}

state.blocks = assignBlocks([...kept], state.blocks);
await saveState(state);

function renderWith(ids: string[]): RenderedShared {
  const included: Record<string, string> = {};
  for (const id of ids) {
    const stored = state.secrets[id];
    if (stored) included[id] = stored.secret;
  }
  return renderShared({ description, stack, blocks: state.blocks, included });
}

async function writeRendered(rendered: RenderedShared): Promise<void> {
  for (const file of rendered.generated) {
    const target = join(rendered.dir, file.path);
    await mkdir(dirname(target), { recursive: true });
    // The overlay holds onboarding secrets. Node configuration is mounted into containers
    // that run as another user, so it must stay readable.
    const mode = file.private ? 0o600 : 0o644;
    await writeFile(target, file.content, { mode });
    await chmod(target, mode);
  }
}

const withSecrets = (): string[] => description.validators.filter((id) => state.secrets[id] !== undefined);

if (values.stop || values.down) {
  const rendered = renderWith(withSecrets());
  await writeRendered(rendered);
  const result = await composeAll(rendered, values.down ? ["down", "-v", "--remove-orphans"] : ["stop"], { live: true });
  process.exit(result.code);
}

// ---------------------------------------------------------------------------------------
// Pre-flight.

const before = await snapshot(project);
const alreadyRunning = Object.values(before).some((container) => container.state === "running");

const info = JSON.parse(await runOk("docker", ["info", "--format", "{{json .}}"])) as { MemTotal: number };
const vmMiB = Math.round(info.MemTotal / 1048576);
const usage = (await runOk("docker", ["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}"]))
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [name, memory] = line.split("\t");
    return { name: name ?? "", mib: toMiB((memory ?? "").split("/")[0] ?? "") || 0 };
  });
const othersMiB = Math.round(usage.filter((row) => !row.name.startsWith(`${project}-`)).reduce((sum, row) => sum + row.mib, 0));
const neededMiB = estimateMiB(description.validators.length);
console.log(`pre-flight: Docker has ${vmMiB} MiB, other containers use ${othersMiB} MiB, this network needs about ${neededMiB} MiB`);
if (!alreadyRunning && neededMiB > vmMiB - othersMiB) {
  console.error(`refusing to start: about ${neededMiB} MiB needed, ${vmMiB - othersMiB} MiB available. Stop other containers or give Docker more memory.`);
  process.exit(1);
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

if (!alreadyRunning) {
  const placeholder = renderShared({
    description,
    stack,
    blocks: state.blocks,
    included: Object.fromEntries(description.validators.map((id) => [id, "placeholder"])),
  });
  const busy: number[] = [];
  for (const port of placeholder.publishedPorts) if (!(await portFree(port))) busy.push(port);
  if (busy.length > 0) {
    console.error(`refusing to start: host ports already in use: ${busy.join(", ")}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------------------
// Applying one configuration.

async function waitHealthy(container: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const status = (await run("docker", ["inspect", "--format", "{{.State.Health.Status}}", container])).stdout.trim();
    if (status === "healthy") return;
    if (Date.now() - started > timeoutMs) throw new Error(`${container} is ${status || "missing"} after ${timeoutMs / 1000}s`);
    await sleep(2000);
  }
}

// Databases for generated nodes are created inside the running Postgres, so Postgres itself
// never restarts when validators come and go. The user is upstream's default in common.env.
async function ensureDatabases(rendered: RenderedShared): Promise<string[]> {
  const psql = ["exec", rendered.containers.postgres, "psql", "-v", "ON_ERROR_STOP=1", "-U", "cnadmin", "-d", "postgres"];
  const existing = new Set((await runOk("docker", [...psql, "-tAc", "SELECT datname FROM pg_database"])).split("\n").map((line) => line.trim()));
  const created: string[] = [];
  for (const database of rendered.validators.flatMap((v) => v.databases)) {
    if (existing.has(database)) continue;
    await runOk("docker", [...psql, "-c", `CREATE DATABASE "${database}"`]);
    created.push(database);
    crashPoint("after-first-database");
  }
  return created;
}

async function ready(port: number, path: string): Promise<boolean> {
  return (await http(`${base(port)}${path}`)).status === 200;
}

async function waitReady(rendered: RenderedShared, timeoutMs: number, fresh: string[] = []): Promise<number> {
  const checks: [string, () => Promise<boolean>][] = [
    ["scan", () => ready(rendered.sv.scan, "/api/scan/readyz")],
    ["sv app", () => ready(rendered.sv.svApp, "/api/sv/readyz")],
    ["sv validator", () => ready(rendered.sv.validatorApi, "/api/validator/readyz")],
    ...rendered.validators.map((v): [string, () => Promise<boolean>] => [v.id, () => ready(v.ports.validatorApi, "/api/validator/readyz")]),
  ];
  const started = Date.now();
  let lastLog = 0;
  for (;;) {
    const results = await Promise.all(checks.map(([, check]) => check()));
    const elapsed = Date.now() - started;
    await maybeKillHost(rendered, fresh, results);
    if (results.every(Boolean)) return Math.round(elapsed / 1000);
    const crashed = Object.entries(await snapshot(project)).filter(([, container]) => container.state === "exited" && container.exitCode !== 0);
    if (crashed.length > 0) throw new Error(`containers exited: ${crashed.map(([name, container]) => `${name} (${container.exitCode})`).join(", ")}`);
    if (elapsed > timeoutMs) throw new Error(`not ready after ${Math.round(elapsed / 1000)}s: ${checks.filter((_, index) => !results[index]).map(([name]) => name).join(", ")}`);
    if (elapsed - lastLog >= 30000) {
      console.log(`  waiting: ${Math.round(elapsed / 1000)}s, not ready yet: ${checks.filter((_, index) => !results[index]).map(([name]) => name).join(", ")}`);
      lastLog = elapsed;
    }
    // A finer poll while a kill-after-license hook is armed, so the window is not missed.
    await sleep(values.crash?.endsWith("-after-license") ? 1000 : 5000);
  }
}

// A testing hook: kills a shared host while a new validator is still starting, after the SV and
// the validators that were already there are ready again. That is the window in which a new
// validator onboards. Whether the SV had already granted its license is recorded.
async function maybeKillHost(rendered: RenderedShared, fresh: string[], results: boolean[]): Promise<void> {
  const hosts: Record<string, string> = {
    "kill-splice-while-starting": rendered.containers.splice,
    "kill-canton-while-starting": rendered.containers.canton,
    "kill-splice-after-license": rendered.containers.splice,
    "kill-canton-after-license": rendered.containers.canton,
  };
  const host = values.crash === undefined ? undefined : hosts[values.crash];
  if (host === undefined || fresh.length === 0) return;
  const svReady = results.slice(0, 3).every(Boolean);
  const oldReady = rendered.validators.every((v, index) => fresh.includes(v.id) || results[3 + index]);
  const freshStarting = rendered.validators.some((v, index) => fresh.includes(v.id) && !results[3 + index]);
  if (!(svReady && oldReady && freshStarting)) return;
  const licenses = await http(`${base(rendered.sv.scan)}/api/scan/v0/admin/validator/licenses?limit=1000`);
  const licensed = Object.fromEntries(rendered.validators.filter((v) => fresh.includes(v.id)).map((v) => [v.id, licenses.body.includes(`${v.partyHint}::`)]));
  // The after-license variants wait until the SV has granted every new validator its license.
  if (values.crash?.endsWith("-after-license") && !Object.values(licensed).every(Boolean)) return;
  console.log(`CRASH killing ${host} while ${fresh.join(", ")} starts. License already granted: ${JSON.stringify(licensed)}`);
  await runOk("docker", ["kill", host]);
  process.exit(137);
}

interface Applied {
  label: string;
  hash: string;
  validators: string[];
  databasesCreated: string[];
  readySeconds: number;
}

async function bringUp(rendered: RenderedShared, fresh: string[] = []): Promise<{ created: string[]; seconds: number }> {
  const started = Date.now();
  // Postgres first: a generated node's databases have to exist before the node starts.
  const postgres = await compose(rendered, ["up", "-d", "postgres"]);
  if (postgres.code !== 0) throw new Error(`could not start Postgres: ${postgres.stderr.trim()}`);
  await waitHealthy(rendered.containers.postgres, 180000);
  const created = await ensureDatabases(rendered);
  if (values.crash === "during-up" && fresh.length > 0) {
    // Kills the Compose client five seconds into recreating the shared hosts.
    await compose(rendered, ["up", "-d", "--remove-orphans"], { live: true, timeoutMs: 5000 });
    crashPoint("during-up");
  }
  const up = await compose(rendered, ["up", "-d", "--remove-orphans"], { live: true });
  if (up.code !== 0) throw new Error("compose up failed");
  await waitReady(rendered, deadlineMs, fresh);
  return { created, seconds: Math.round((Date.now() - started) / 1000) };
}

async function apply(rendered: RenderedShared, label: string): Promise<Applied> {
  const renderProblems = validateRendered(rendered);
  if (renderProblems.length > 0) throw new Error(`${label}: invalid configuration:\n  ${renderProblems.join("\n  ")}`);
  await writeRendered(rendered);
  const configProblems = checkSharedEffective(rendered, await effectiveConfig(rendered));
  if (configProblems.length > 0) throw new Error(`${label}: merged configuration breaks the rules:\n  ${configProblems.join("\n  ")}`);
  console.log(`${label}: configuration ${rendered.hash} with ${rendered.validators.length} generated validators`);

  const fresh = rendered.validators.map((v) => v.id).filter((id) => !(state.applied?.included ?? []).includes(id));
  try {
    const result = await bringUp(rendered, fresh);
    state.applied = { hash: rendered.hash, included: rendered.validators.map((v) => v.id), at: new Date().toISOString() };
    await saveState(state);
    console.log(`${label}: ready after ${result.seconds}s${result.created.length > 0 ? `, created ${result.created.join(", ")}` : ""}`);
    return { label, hash: rendered.hash, validators: rendered.validators.map((v) => v.id), databasesCreated: result.created, readySeconds: result.seconds };
  } catch (error) {
    // Roll back to the configuration that last became ready, if there is one.
    const previous = state.applied;
    if (previous && previous.hash !== rendered.hash) {
      console.error(`${label} failed, restoring configuration ${previous.hash}: ${error instanceof Error ? error.message : String(error)}`);
      const restored = renderWith(previous.included);
      await writeRendered(restored);
      await bringUp(restored);
      console.error(`configuration ${previous.hash} restored`);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------
// Converge: phase 1 with the validators that already have secrets, phase 2 for the rest.

const phases: Applied[] = [];
for (let phase = 1; phase <= 2; phase++) {
  phases.push(await apply(renderWith(withSecrets()), `phase ${phase}`));
  const missing = description.validators.filter((id) => state.secrets[id] === undefined);
  if (missing.length === 0) break;
  if (phase === 2) throw new Error(`still without secrets after phase 2: ${missing.join(", ")}`);
  const sv = renderWith([]).sv;
  for (const id of missing) {
    const probe = await http(`${base(sv.svApp)}/api/sv/v0/devnet/onboard/validator/prepare`, { method: "POST" });
    if (probe.status !== 200) throw new Error(`no onboarding secret for ${id}: ${probe.status} ${probe.body}`);
    state.secrets[id] = { secret: probe.body.trim(), issuedAt: new Date().toISOString() };
  }
  crashPoint("after-secrets");
  await saveState(state);
  console.log(`issued onboarding secrets for ${missing.join(", ")}`);
}

// ---------------------------------------------------------------------------------------
// Approved removals: the network now runs without them, so their databases can go.

const dropped: string[] = [];
if (removed.length > 0) {
  const postgresContainer = renderWith([]).containers.postgres;
  for (const id of removed) {
    for (const database of [`participant-${id}`, `validator-${id}`]) {
      await runOk("docker", ["exec", postgresContainer, "psql", "-v", "ON_ERROR_STOP=1", "-U", "cnadmin", "-d", "postgres", "-c", `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`]);
      dropped.push(database);
    }
    delete state.secrets[id];
    delete state.blocks[id];
  }
  await saveState(state);
  console.log(`removed ${removed.join(", ")}: dropped ${dropped.join(", ")}`);
}

// ---------------------------------------------------------------------------------------
// What changed, and what is running.

const after = await snapshot(project);
const changes: string[] = [];
for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
  const was: ContainerRun | undefined = before[name];
  const now: ContainerRun | undefined = after[name];
  if (!was) changes.push(`${name}: created`);
  else if (!now) changes.push(`${name}: removed`);
  else if (was.id !== now.id) changes.push(`${name}: recreated`);
  else if (was.startedAt !== now.startedAt) changes.push(`${name}: restarted`);
  else if (was.state !== now.state) changes.push(`${name}: ${was.state} -> ${now.state}`);
}
console.log(changes.length === 0 ? "no container was created, recreated, or restarted" : `container changes: ${changes.join("; ")}`);

const token = hs256Token(ADMIN_USER, AUDIENCE);
const final = renderWith(withSecrets());
const identities = [];
for (const v of final.validators) {
  const headers = { Authorization: `Bearer ${token}` };
  const id = await http(`${base(v.ports.jsonApi)}/v2/parties/participant-id`, { headers });
  const sync = await http(`${base(v.ports.jsonApi)}/v2/state/connected-synchronizers`, { headers });
  const parties = await http(`${base(v.ports.jsonApi)}/v2/parties`, { headers });
  const withoutToken = await http(`${base(v.ports.jsonApi)}/v2/parties`);
  const participantId = id.status === 200 ? (JSON.parse(id.body) as { participantId: string }).participantId : `error ${id.status}`;
  const local = parties.status === 200 ? (JSON.parse(parties.body) as { partyDetails: { party: string; isLocal: boolean }[] }).partyDetails.filter((party) => party.isLocal).map((party) => party.party) : [];
  const row = {
    id: v.id,
    participantId,
    ownParticipant: participantId.startsWith(`${v.id}::`),
    onGlobal: sync.body.includes('"global"'),
    operatorPartyHosted: local.some((party) => party.startsWith(`${v.partyHint}::`)),
    requestWithoutTokenStatus: withoutToken.status,
  };
  identities.push(row);
  console.log(`  ${v.id}: participant ${participantId.slice(0, 40)} own=${row.ownParticipant} global=${row.onGlobal} operator=${row.operatorPartyHosted} no-token=${row.requestWithoutTokenStatus}`);
}

if (changes.length > 0) {
  console.log("settling for 60s before measuring memory");
  await sleep(60000);
}
const stats = await containerStats(project);
const totalMiB = stats.reduce((sum, row) => sum + row.memoryMiB, 0);
for (const row of stats) console.log(`  ${String(row.memoryMiB).padStart(5)} MiB of ${String(row.limitMiB).padStart(5)}  ${row.name}`);
console.log(`total ${totalMiB} MiB for the SV and ${final.validators.length} generated validators`);
const jvms = { canton: await jvmMemory(final.containers.canton), splice: await jvmMemory(final.containers.splice) };
console.log(`  canton: ${JSON.stringify(jvms.canton)}`);
console.log(`  splice: ${JSON.stringify(jvms.splice)}`);

const passed = identities.every((row) => row.ownParticipant && row.onGlobal && row.operatorPartyHosted);
await mkdir(resultsDir, { recursive: true });
const result = {
  experiment: "E12",
  at: new Date().toISOString(),
  description,
  passed,
  startedWithNetworkRunning: alreadyRunning,
  phases,
  containerChanges: changes,
  removed,
  databasesDropped: dropped,
  memoryModel: final.memory,
  totalMiB,
  containers: stats,
  jvms,
  identities,
};
await writeFile(join(resultsDir, `e12-${Date.now()}.json`), JSON.stringify(result, null, 2) + "\n");
console.log(passed ? "E12 passed" : "E12 FAILED");
process.exit(passed ? 0 : 1);
