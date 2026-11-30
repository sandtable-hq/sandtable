// Experiments E5 and E13 (PLAN.md section 18): removal, re-adding, parking, and bringing back,
// in the shared layout. Works on the E12 network.
//
//   node e2e/spike/e5-lifecycle.ts --only cleanup     approve the removal of E4's broken validator
//   node e2e/spike/e5-lifecycle.ts --only lifecycle   park and bring back one validator, then
//                                                      remove one and add it again under the same id
//
// "Take a validator offline" needs the Admin API and is left for E6.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { snapshot } from "./lib/compose.ts";
import { repoRoot, resultsDir, workDir } from "./lib/paths.ts";
import { http } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import { ADMIN_USER, AUDIENCE, partyHint, svPorts, validatorPorts, type SharedDescription, type ValidatorPorts } from "./lib/shared.ts";
import { hs256Token } from "./lib/token.ts";

const { values } = parseArgs({ options: { only: { type: "string" } } });
const only = values.only?.split(",");
const selected = (step: string): boolean => only === undefined || only.includes(step);

const baseDescription = JSON.parse(await readFile(join(repoRoot, "e2e", "spike", "networks", "e12.json"), "utf8")) as SharedDescription;
const project = `wb-${baseDescription.network}`;
const statePath = join(workDir, "spike", "shared", baseDescription.network, "state.json");
const descriptionPath = join(workDir, "spike", "e5", "description.json");
const driver = join(repoRoot, "e2e", "spike", "e12-shared.ts");
const postgres = `${project}-postgres`;
const headers = { Authorization: `Bearer ${hs256Token(ADMIN_USER, AUDIENCE)}` };

interface State {
  blocks: Record<string, number>;
  secrets: Record<string, unknown>;
  applied?: { included: string[] };
}
const readState = async (): Promise<State> => JSON.parse(await readFile(statePath, "utf8")) as State;

async function describe(validators: string[], parked: string[] = []): Promise<SharedDescription> {
  const description: SharedDescription = { ...baseDescription, validators, ...(parked.length > 0 ? { parked } : {}) };
  await mkdir(join(workDir, "spike", "e5"), { recursive: true });
  await writeFile(descriptionPath, JSON.stringify(description, null, 2) + "\n");
  return description;
}

interface DriverRun {
  exitCode: number;
  seconds: number;
  lines: string[];
}

async function driverRun(extra: string[] = []): Promise<DriverRun> {
  const started = Date.now();
  const result = await run("node", [driver, descriptionPath, ...extra], { timeoutMs: 30 * 60 * 1000 });
  const lines = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .filter((line) => /removing|removed|approve|phase \d: ready|issued|container changes|no container was|E12 (passed|FAILED)|Error/.test(line))
    .map((line) => line.trim().slice(0, 240));
  return { exitCode: result.code, seconds: Math.round((Date.now() - started) / 1000), lines };
}

interface Inspection {
  ready: boolean;
  participantId: string;
  operatorParties: number;
  licenses: number;
}

async function licensesFor(id: string): Promise<number> {
  const response = await http(`http://127.0.0.1:${svPorts(baseDescription).scan}/api/scan/v0/admin/validator/licenses?limit=1000`);
  if (response.status !== 200) return -1;
  const parsed = JSON.parse(response.body) as { validator_licenses: unknown[] };
  return parsed.validator_licenses.filter((entry) => JSON.stringify(entry).includes(`${partyHint(id)}::`)).length;
}

async function inspect(id: string, ports: ValidatorPorts): Promise<Inspection> {
  const ready = (await http(`http://127.0.0.1:${ports.validatorApi}/api/validator/readyz`)).status === 200;
  const idProbe = await http(`http://127.0.0.1:${ports.jsonApi}/v2/parties/participant-id`, { headers });
  const participantId = idProbe.status === 200 ? (JSON.parse(idProbe.body) as { participantId: string }).participantId : `unreachable (${idProbe.status})`;
  const parties = await http(`http://127.0.0.1:${ports.jsonApi}/v2/parties`, { headers });
  const operatorParties =
    parties.status === 200
      ? (JSON.parse(parties.body) as { partyDetails: { party: string; isLocal: boolean }[] }).partyDetails.filter((party) => party.isLocal && party.party.startsWith(`${partyHint(id)}::`)).length
      : -1;
  return { ready, participantId, operatorParties, licenses: await licensesFor(id) };
}

async function databases(): Promise<string[]> {
  return (await runOk("docker", ["exec", postgres, "psql", "-U", "cnadmin", "-d", "postgres", "-tAc", "SELECT datname FROM pg_database"]))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function allOthersReady(except: string[]): Promise<boolean> {
  const state = await readState();
  for (const id of state.applied?.included ?? []) {
    if (except.includes(id)) continue;
    const block = state.blocks[id];
    if (block === undefined) return false;
    if ((await http(`http://127.0.0.1:${validatorPorts(baseDescription, block).validatorApi}/api/validator/readyz`)).status !== 200) return false;
  }
  return true;
}

const results: Record<string, unknown> = {};
const checks: { step: string; check: string; ok: boolean; detail?: string }[] = [];
function expect(step: string, check: string, ok: boolean, detail?: unknown): void {
  checks.push({ step, check, ok, ...(detail === undefined ? {} : { detail: JSON.stringify(detail) }) });
  console.log(`  ${ok ? "ok  " : "FAIL"} ${check}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

if (selected("cleanup")) {
  console.log("cleanup: E4 left a validator that never started, with two databases");
  const state = await readState();
  const running = state.applied?.included ?? [];
  await describe(running);
  const before = await snapshot(project);
  const refused = await driverRun();
  expect("cleanup", "the driver refuses an unapproved removal", refused.exitCode === 3, refused.lines.find((line) => line.includes("removing")));
  expect("cleanup", "nothing changed while refusing", JSON.stringify(before) === JSON.stringify(await snapshot(project)));
  const approvedRun = await driverRun(["--approve-removal", "broken"]);
  expect("cleanup", "the approved removal succeeds", approvedRun.exitCode === 0, approvedRun.lines.filter((line) => /removed|container/.test(line)));
  const remaining = await databases();
  expect("cleanup", "its databases are gone", !remaining.includes("participant-broken") && !remaining.includes("validator-broken"));
  expect("cleanup", "its secret is forgotten", (await readState()).secrets.broken === undefined);
  results.cleanup = { refused, approvedRun };
}

if (selected("lifecycle")) {
  const state = await readState();
  const running = state.applied?.included ?? [];
  const parkTarget = "c2";
  const removeTarget = "c1";
  if (!running.includes(parkTarget) || !running.includes(removeTarget)) throw new Error(`the network must run ${parkTarget} and ${removeTarget}`);
  const portsOf = (id: string): ValidatorPorts => validatorPorts(baseDescription, state.blocks[id] ?? -1);
  const parkPorts = portsOf(parkTarget);
  const removePorts = portsOf(removeTarget);
  const beforePark = await inspect(parkTarget, parkPorts);
  const beforeRemove = await inspect(removeTarget, removePorts);
  console.log(`before: ${parkTarget} ${beforePark.participantId.slice(0, 30)}, ${removeTarget} ${beforeRemove.participantId.slice(0, 30)}`);

  console.log(`step A: drop ${removeTarget} from the description without approval`);
  await describe(running.filter((id) => id !== removeTarget));
  const snapA = await snapshot(project);
  const refused = await driverRun();
  expect("A", "refused with exit 3", refused.exitCode === 3);
  expect("A", "nothing changed", JSON.stringify(snapA) === JSON.stringify(await snapshot(project)));

  console.log(`step B: park ${parkTarget}`);
  await describe(running.filter((id) => id !== parkTarget), [parkTarget]);
  const park = await driverRun();
  expect("B", "the driver succeeds", park.exitCode === 0, `${park.seconds}s`);
  const parked = await inspect(parkTarget, parkPorts);
  expect("B", `${parkTarget} no longer answers`, !parked.ready && parked.participantId.startsWith("unreachable"));
  expect("B", `${parkTarget} keeps its databases`, (await databases()).includes(`participant-${parkTarget}`));
  expect("B", `${parkTarget} keeps its license`, parked.licenses === 1, parked.licenses);
  expect("B", "every other validator is ready", await allOthersReady([parkTarget]));

  console.log(`step C: bring ${parkTarget} back`);
  await describe(running);
  const back = await driverRun();
  expect("C", "the driver succeeds", back.exitCode === 0, `${back.seconds}s`);
  const returned = await inspect(parkTarget, parkPorts);
  expect("C", `${parkTarget} is ready`, returned.ready);
  expect("C", `${parkTarget} has the same identity`, returned.participantId === beforePark.participantId, returned.participantId.slice(0, 40));
  expect("C", `${parkTarget} has one operator party and one license`, returned.operatorParties === 1 && returned.licenses === 1, { parties: returned.operatorParties, licenses: returned.licenses });

  console.log(`step D: remove ${removeTarget}, approved`);
  await describe(running.filter((id) => id !== removeTarget));
  const remove = await driverRun(["--approve-removal", removeTarget]);
  expect("D", "the driver succeeds", remove.exitCode === 0, `${remove.seconds}s`);
  const gone = await inspect(removeTarget, removePorts);
  const afterRemoveDatabases = await databases();
  expect("D", `${removeTarget} no longer answers`, !gone.ready);
  expect("D", `${removeTarget}'s databases are dropped`, !afterRemoveDatabases.includes(`participant-${removeTarget}`) && !afterRemoveDatabases.includes(`validator-${removeTarget}`));
  expect("D", `the SV still lists ${removeTarget}'s license`, gone.licenses === 1, gone.licenses);
  expect("D", "every other validator is ready", await allOthersReady([removeTarget]));

  console.log(`step E: add ${removeTarget} again under the same id`);
  await describe(running);
  const readd = await driverRun();
  expect("E", "the driver succeeds", readd.exitCode === 0, `${readd.seconds}s`);
  const newState = await readState();
  const readded = await inspect(removeTarget, validatorPorts(baseDescription, newState.blocks[removeTarget] ?? -1));
  expect("E", `${removeTarget} is ready`, readded.ready);
  expect("E", `${removeTarget} has a new identity`, readded.participantId.startsWith(`${removeTarget}::`) && readded.participantId !== beforeRemove.participantId, readded.participantId.slice(0, 40));
  expect("E", "it has one operator party", readded.operatorParties === 1, readded.operatorParties);
  expect("E", "the SV now lists two licenses for that party hint, old and new", readded.licenses === 2, readded.licenses);
  expect("E", "it got a port block", newState.blocks[removeTarget] !== undefined, newState.blocks[removeTarget]);
  results.lifecycle = { refused, park, back, remove, readd, beforePark, parked, returned, beforeRemove, gone, readded };
}

await mkdir(resultsDir, { recursive: true });
await writeFile(join(resultsDir, `e5-${Date.now()}.json`), JSON.stringify({ experiment: "E5 and E13", at: new Date().toISOString(), checks, results }, null, 2) + "\n");
const failedChecks = checks.filter((check) => !check.ok);
console.log(failedChecks.length === 0 ? `E5 passed: ${checks.length} checks` : `E5: ${failedChecks.length} of ${checks.length} checks failed`);
process.exit(failedChecks.length === 0 ? 0 : 1);
