// Experiment E4 (PLAN.md section 18): interrupted and failed changes in the shared layout.
//
// Starts from the E12 network. Each scenario adds one validator, crashes at a named point
// while doing so, then runs the driver again and checks that the network converged with
// nothing duplicated. A last scenario adds a validator that cannot start, and checks that
// the configuration which last became ready is restored.
//
//   node e2e/spike/e4-interrupt.ts                 every scenario
//   node e2e/spike/e4-interrupt.ts --only c3,c4    some of them
//
// Scenarios:
//   c1  the driver stops after the SV issued the secret, before it was saved
//   c2  the driver stops after creating the first of the new validator's two databases
//   c3  the Compose client is killed five seconds into recreating the shared hosts
//   c4  the Splice host is killed while the new validator is starting
//   c5  the Canton host is killed while the new validator is starting
//   c6  the Compose client is killed five seconds into recreating the shared hosts, with a
//       new validator in the configuration (c3 hit an unchanged step and recreated nothing)
//   c7  the Splice host is killed after the SV granted the new validator's license, before
//       the validator was ready
//   rollback  a validator with a secret the SV never issued

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { repoRoot, resultsDir, workDir } from "./lib/paths.ts";
import { http } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import { ADMIN_USER, AUDIENCE, partyHint, svPorts, validatorPorts, type SharedDescription } from "./lib/shared.ts";
import { hs256Token } from "./lib/token.ts";

const { values } = parseArgs({ options: { only: { type: "string" } } });

const baseDescription = JSON.parse(await readFile(join(repoRoot, "e2e", "spike", "networks", "e12.json"), "utf8")) as SharedDescription;
const e4Dir = join(workDir, "spike", "e4");
const descriptionPath = join(e4Dir, "description.json");
const statePath = join(workDir, "spike", "shared", baseDescription.network, "state.json");
const driver = join(repoRoot, "e2e", "spike", "e12-shared.ts");
const postgres = `wb-${baseDescription.network}-postgres`;

const scenarios = [
  { id: "c1", crash: "after-secrets" },
  { id: "c2", crash: "after-first-database" },
  { id: "c3", crash: "during-up" },
  { id: "c4", crash: "kill-splice-while-starting" },
  { id: "c5", crash: "kill-canton-while-starting" },
  { id: "c6", crash: "during-up" },
  { id: "c7", crash: "kill-splice-after-license" },
];
const only = values.only?.split(",");
const selected = (id: string): boolean => only === undefined || only.includes(id);

async function writeDescription(validators: string[]): Promise<SharedDescription> {
  const description = { ...baseDescription, validators };
  await mkdir(e4Dir, { recursive: true });
  await writeFile(descriptionPath, JSON.stringify(description, null, 2) + "\n");
  return description;
}

interface DriverRun {
  exitCode: number;
  seconds: number;
  summary: string[];
}

async function driverRun(extra: string[]): Promise<DriverRun> {
  const started = Date.now();
  const result = await run("node", [driver, descriptionPath, ...extra], { timeoutMs: 30 * 60 * 1000 });
  const output = `${result.stdout}\n${result.stderr}`;
  const summary = output
    .split("\n")
    .filter((line) => /CRASH|phase \d|issued|restor|container changes|no container was|E12 (passed|FAILED)|refusing|Error|failed|not ready/.test(line))
    .map((line) => line.trim().slice(0, 300));
  return { exitCode: result.code, seconds: Math.round((Date.now() - started) / 1000), summary };
}

// The network as it actually is, compared with what it should be.
interface Verification {
  ok: boolean;
  problems: string[];
  validators: Record<string, { participantId: string; operatorParties: number; licenses: number; onGlobal: boolean; ready: boolean }>;
  databases: { missing: string[]; unexpected: string[] };
}

const knownParticipants: Record<string, string> = {};

function arrayIn(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") for (const inner of Object.values(value)) if (Array.isArray(inner)) return inner;
  return [];
}

async function verify(description: SharedDescription, expectedDatabasesFor: string[]): Promise<Verification> {
  const problems: string[] = [];
  const state = JSON.parse(await readFile(statePath, "utf8")) as { blocks: Record<string, number> };
  const headers = { Authorization: `Bearer ${hs256Token(ADMIN_USER, AUDIENCE)}` };
  const sv = svPorts(description);
  const licenseResponse = await http(`http://127.0.0.1:${sv.scan}/api/scan/v0/admin/validator/licenses?limit=1000`);
  const licenses = licenseResponse.status === 200 ? arrayIn(JSON.parse(licenseResponse.body)).map((entry) => JSON.stringify(entry)) : [];
  if (licenseResponse.status !== 200) problems.push(`Scan licenses: ${licenseResponse.status}`);

  const validators: Verification["validators"] = {};
  for (const id of description.validators) {
    const block = state.blocks[id];
    if (block === undefined) {
      problems.push(`${id}: no port block`);
      continue;
    }
    const ports = validatorPorts(description, block);
    const hint = partyHint(id);
    const ready = (await http(`http://127.0.0.1:${ports.validatorApi}/api/validator/readyz`)).status === 200;
    const idProbe = await http(`http://127.0.0.1:${ports.jsonApi}/v2/parties/participant-id`, { headers });
    const participantId = idProbe.status === 200 ? (JSON.parse(idProbe.body) as { participantId: string }).participantId : `error ${idProbe.status}`;
    const partiesProbe = await http(`http://127.0.0.1:${ports.jsonApi}/v2/parties`, { headers });
    const operatorParties =
      partiesProbe.status === 200
        ? (JSON.parse(partiesProbe.body) as { partyDetails: { party: string; isLocal: boolean }[] }).partyDetails.filter((party) => party.isLocal && party.party.startsWith(`${hint}::`)).length
        : -1;
    const onGlobal = (await http(`http://127.0.0.1:${ports.jsonApi}/v2/state/connected-synchronizers`, { headers })).body.includes('"global"');
    const licenseCount = licenses.filter((entry) => entry.includes(`${hint}::`)).length;
    validators[id] = { participantId, operatorParties, licenses: licenseCount, onGlobal, ready };

    if (!ready) problems.push(`${id}: not ready`);
    if (!participantId.startsWith(`${id}::`)) problems.push(`${id}: participant id is ${participantId}`);
    if (operatorParties !== 1) problems.push(`${id}: ${operatorParties} operator parties`);
    if (licenseCount !== 1) problems.push(`${id}: ${licenseCount} validator licenses`);
    if (!onGlobal) problems.push(`${id}: not connected to global`);
    const before = knownParticipants[id];
    if (before !== undefined && before !== participantId) problems.push(`${id}: participant id changed from ${before} to ${participantId}`);
    if (participantId.startsWith(`${id}::`)) knownParticipants[id] = participantId;
  }

  const existing = (await runOk("docker", ["exec", postgres, "psql", "-U", "cnadmin", "-d", "postgres", "-tAc", "SELECT datname FROM pg_database"]))
    .split("\n")
    .map((line) => line.trim())
    .filter((name) => /^(participant|validator)-/.test(name));
  const upstreamOwn = new Set(["participant-sv", "validator-sv", "participant-app-provider", "validator-app-provider", "participant-app-user", "validator-app-user"]);
  const expected = new Set(expectedDatabasesFor.flatMap((id) => [`participant-${id}`, `validator-${id}`]));
  const missing = [...expected].filter((name) => !existing.includes(name));
  const unexpected = existing.filter((name) => !expected.has(name) && !upstreamOwn.has(name));
  if (missing.length > 0) problems.push(`databases missing: ${missing.join(", ")}`);
  return { ok: problems.length === 0, problems, validators, databases: { missing, unexpected } };
}

function report(label: string, verification: Verification): void {
  console.log(`  ${label}: ${verification.ok ? "converged, nothing duplicated" : `PROBLEMS: ${verification.problems.join("; ")}`}`);
  if (verification.databases.unexpected.length > 0) console.log(`  leftover databases: ${verification.databases.unexpected.join(", ")}`);
}

const results: Record<string, unknown> = {};
// Start from what the network runs now, so a partial rerun does not drop earlier validators.
async function appliedNow(): Promise<string[]> {
  try {
    return (JSON.parse(await readFile(statePath, "utf8")) as { applied?: { included: string[] } }).applied?.included ?? [];
  } catch {
    return [];
  }
}
const applied = await appliedNow();
const validators = applied.length > 0 ? [...applied] : [...baseDescription.validators];

console.log("baseline");
await writeDescription(validators);
const baseline = await driverRun([]);
console.log(`  driver exit ${baseline.exitCode} after ${baseline.seconds}s: ${baseline.summary.slice(-2).join(" | ")}`);
const baselineCheck = await verify({ ...baseDescription, validators }, validators);
report("baseline", baselineCheck);
results.baseline = { run: baseline, verification: baselineCheck };

for (const scenario of scenarios) {
  if (!selected(scenario.id) || validators.includes(scenario.id)) continue;
  console.log(`scenario ${scenario.id}: crash at ${scenario.crash}`);
  validators.push(scenario.id);
  const description = await writeDescription(validators);
  const crashed = await driverRun(["--crash", scenario.crash]);
  console.log(`  crash run: exit ${crashed.exitCode} after ${crashed.seconds}s`);
  for (const line of crashed.summary.filter((entry) => entry.includes("CRASH"))) console.log(`    ${line}`);
  const resumed = await driverRun([]);
  console.log(`  resume run: exit ${resumed.exitCode} after ${resumed.seconds}s`);
  for (const line of resumed.summary.filter((entry) => /phase \d: ready|issued|container changes|no container/.test(entry))) console.log(`    ${line.slice(0, 200)}`);
  const verification = await verify(description, validators);
  report(scenario.id, verification);
  results[scenario.id] = { crash: scenario.crash, crashRun: crashed, resumeRun: resumed, crashReached: crashed.exitCode === 137, verification };
}

if (selected("rollback")) {
  console.log("scenario rollback: a validator with a secret the SV never issued");
  const state = JSON.parse(await readFile(statePath, "utf8")) as { secrets: Record<string, { secret: string; issuedAt: string }> };
  state.secrets.broken = { secret: "not-a-secret-the-sv-issued", issuedAt: new Date().toISOString() };
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  await writeDescription([...validators, "broken"]);
  const failing = await driverRun(["--deadline", "480"]);
  console.log(`  run with the broken validator: exit ${failing.exitCode} after ${failing.seconds}s`);
  for (const line of failing.summary.filter((entry) => /restor|failed|exited|not ready/.test(entry))) console.log(`    ${line.slice(0, 240)}`);
  const afterRollback = await verify({ ...baseDescription, validators }, validators);
  report("after rollback", afterRollback);
  await writeDescription(validators);
  const without = await driverRun([]);
  console.log(`  run without it: exit ${without.exitCode} after ${without.seconds}s: ${without.summary.filter((entry) => /container changes|no container/.test(entry)).join(" ")}`);
  results.rollback = { failingRun: failing, verification: afterRollback, runWithout: without };
}

await mkdir(resultsDir, { recursive: true });
await writeFile(join(resultsDir, `e4-${Date.now()}.json`), JSON.stringify({ experiment: "E4", at: new Date().toISOString(), results }, null, 2) + "\n");
console.log("E4 done");
