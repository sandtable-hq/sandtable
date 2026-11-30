// Experiment E2 (PLAN.md section 18): several validators, isolated and linked.
//
// Needs the sv unit from E1 running. Adds validator units one at a time, each as its
// own Compose project with an uplink to the SV, then checks that nothing is crossed.
//
//   node e2e/spike/e2-validators.ts --config-only          render and validate one unit, start nothing
//   node e2e/spike/e2-validators.ts --count 2              add validators and verify
//   node e2e/spike/e2-validators.ts --count 2 --cycles 10  also stop and start units at random
//   node e2e/spike/e2-validators.ts --count 2 --down       remove the validators and their data

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkEffective, composeAll, containerStates, containerStats, effectiveConfig, supervisedUp } from "./lib/compose.ts";
import { resultsDir, unitDir } from "./lib/paths.ts";
import { http } from "./lib/probe.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { renderSv, renderValidator, svOffer, validatorPartyHint, writeUnit, type RenderedUnit } from "./lib/units.ts";

const { values } = parseArgs({
  options: {
    "config-only": { type: "boolean", default: false },
    down: { type: "boolean", default: false },
    count: { type: "string", default: "2" },
    cycles: { type: "string", default: "0" },
    network: { type: "string", default: "spike" },
    "port-base": { type: "string", default: "20000" },
    resources: { type: "string", default: "small" },
    "memory-scale": { type: "string", default: "1" },
    "sv-memory-scale": { type: "string", default: "1" },
    stack: { type: "string", default: "splice-0.10.3" },
  },
});

const stack = await readManifest(values.stack);
await ensureUpstream(stack);
const portBase = Number(values["port-base"]);
const resources = values.resources === "upstream" ? "upstream" : "small";
const count = Number(values.count);
const base = (port: number | undefined): string => `http://127.0.0.1:${port ?? 0}`;

const sv = renderSv({ network: values.network, unit: "global", stack, portBlock: portBase, ui: false, resources, memoryScale: Number(values["sv-memory-scale"]) });
const hub = svOffer(sv);
const unitNames = Array.from({ length: count }, (_, index) => `val-${String.fromCharCode(97 + index)}`);

const placeholderNames = {
  SPLICE_APP_UI_NETWORK_NAME: "Splice",
  SPLICE_APP_UI_NETWORK_FAVICON_URL: "https://www.hyperledger.org/hubfs/hyperledgerfavicon.png",
  SPLICE_APP_UI_AMULET_NAME: "Amulet",
  SPLICE_APP_UI_AMULET_NAME_ACRONYM: "AMT",
  SPLICE_APP_UI_NAME_SERVICE_NAME: "Amulet Name Service",
  SPLICE_APP_UI_NAME_SERVICE_NAME_ACRONYM: "ANS",
};

function render(name: string, index: number, secret: string, names: Record<string, string>): RenderedUnit {
  return renderValidator({
    network: values.network,
    unit: name,
    stack,
    portBlock: portBase + 100 * (index + 1),
    ui: false,
    resources,
    memoryScale: Number(values["memory-scale"]),
    hub,
    onboardingSecret: secret,
    instanceNames: names,
  });
}

if (values["config-only"]) {
  // Renders into a scratch unit, so the files of a real unit with the same name are not touched.
  const unit = render("config-check", 0, "not-a-real-secret", placeholderNames);
  await writeUnit(unit);
  const config = await effectiveConfig(unit);
  const problems = checkEffective(unit, config);
  console.log(`merged config: ${Object.keys(config.services).sort().join(", ")}`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.log(problems.length === 0 ? "merged config passes the unit rules" : "merged config breaks unit rules");
  process.exit(problems.length === 0 ? 0 : 1);
}

// An issued onboarding secret is kept and reused, never blanked: a changed value in the
// rendered env would make Compose recreate the validator container (PLAN.md section 7.5).
interface StoredSecret {
  secret: string;
  issuedAt: string;
}

function secretPath(name: string): string {
  return join(unitDir(values.network, name), "onboarding.json");
}

async function storedSecret(name: string): Promise<StoredSecret | undefined> {
  try {
    return JSON.parse(await readFile(secretPath(name), "utf8")) as StoredSecret;
  } catch {
    return undefined;
  }
}

async function issueSecret(name: string): Promise<StoredSecret> {
  const probe = await http(`${base(sv.ports.svApp)}/api/sv/v0/devnet/onboard/validator/prepare`, { method: "POST" });
  if (probe.status !== 200) throw new Error(`could not get an onboarding secret: ${probe.status} ${probe.body}`);
  const stored = { secret: probe.body.trim(), issuedAt: new Date().toISOString() };
  await mkdir(unitDir(values.network, name), { recursive: true });
  await writeFile(secretPath(name), JSON.stringify(stored) + "\n", { mode: 0o600 });
  return stored;
}

if (values.down) {
  for (const [index, name] of unitNames.entries()) {
    const unit = render(name, index, (await storedSecret(name))?.secret ?? "", placeholderNames);
    console.log(`removing ${unit.project} and its data`);
    await composeAll(unit, ["down", "-v", "--remove-orphans"], { live: true });
  }
  process.exit(0);
}

// The six UI names upstream's start.sh reads from Scan.
const namesProbe = await http(`${base(sv.ports.scan)}/api/scan/v0/splice-instance-names`);
if (namesProbe.status !== 200) throw new Error(`Scan is not answering on ${sv.ports.scan}. Run E1 first.`);
const raw = JSON.parse(namesProbe.body) as Record<string, string>;
const instanceNames = {
  SPLICE_APP_UI_NETWORK_NAME: raw.network_name ?? "",
  SPLICE_APP_UI_NETWORK_FAVICON_URL: raw.network_favicon_url ?? "",
  SPLICE_APP_UI_AMULET_NAME: raw.amulet_name ?? "",
  SPLICE_APP_UI_AMULET_NAME_ACRONYM: raw.amulet_name_acronym ?? "",
  SPLICE_APP_UI_NAME_SERVICE_NAME: raw.name_service_name ?? "",
  SPLICE_APP_UI_NAME_SERVICE_NAME_ACRONYM: raw.name_service_name_acronym ?? "",
};

interface PartyDetails {
  party: string;
  isLocal: boolean;
}

async function readyz(unit: RenderedUnit): Promise<boolean> {
  return (await http(`${base(unit.ports.validatorApi)}/api/validator/readyz`)).status === 200;
}

// Everything we can learn about who a unit is, read from its own endpoints.
async function identity(unit: RenderedUnit): Promise<{ participantId: string; localParties: string[]; synchronizers: string }> {
  const participant = await http(`${base(unit.ports.jsonApi)}/v2/parties/participant-id`);
  const parties = await http(`${base(unit.ports.jsonApi)}/v2/parties`);
  const synchronizers = await http(`${base(unit.ports.jsonApi)}/v2/state/connected-synchronizers`);
  const participantId = participant.status === 200 ? (JSON.parse(participant.body) as { participantId: string }).participantId : `error ${participant.status}`;
  const localParties =
    parties.status === 200
      ? (JSON.parse(parties.body) as { partyDetails: PartyDetails[] }).partyDetails.filter((party) => party.isLocal).map((party) => party.party)
      : [`error ${parties.status}`];
  return { participantId, localParties, synchronizers: synchronizers.body.slice(0, 400) };
}

const units: RenderedUnit[] = [];
const timings: Record<string, number> = {};

const supervisedRestarts: Record<string, { service: string; exitCode: number }[]> = {};

for (const [index, name] of unitNames.entries()) {
  // Reuse the stored secret while it can still be valid or has already been used.
  // A fresh one is issued only for a unit that has none, or whose unused secret is older than 50 minutes.
  let stored = await storedSecret(name);
  const probeUnit = render(name, index, stored?.secret ?? "", instanceNames);
  const alreadyReady = await readyz(probeUnit);
  const ageMinutes = stored ? (Date.now() - Date.parse(stored.issuedAt)) / 60000 : Infinity;
  if (!alreadyReady && (stored === undefined || ageMinutes > 50)) stored = await issueSecret(name);
  if (stored === undefined) throw new Error(`${name}: running without a recorded secret, refusing to re-render it`);

  const unit = render(name, index, stored.secret, instanceNames);
  await writeUnit(unit);
  const config = await effectiveConfig(unit);
  const problems = checkEffective(unit, config);
  if (problems.length > 0) throw new Error(`${name}: merged configuration breaks unit rules:\n  ${problems.join("\n  ")}`);

  const result = await supervisedUp(unit, () => readyz(unit), { timeoutMs: 15 * 60 * 1000, maxRestarts: 5, label: `${name} to be ready` });
  timings[name] = result.seconds;
  supervisedRestarts[name] = result.restarts;
  console.log(`${name}: ready after ${timings[name]}s with ${result.restarts.length} supervised restarts`);
  units.push(unit);
}

// The check that matters: every unit's validator app is attached to its own participant.
// If a name had resolved across units, a unit's operator party would be hosted elsewhere.
async function verify(label: string): Promise<{ ok: boolean; details: unknown[] }> {
  const details = [];
  let ok = true;
  const seenParticipants = new Set<string>();
  for (const unit of units) {
    const who = await identity(unit);
    const ownHint = validatorPartyHint(values.network, unit.unit);
    const hasOwn = who.localParties.some((party) => party.startsWith(`${ownHint}::`));
    const foreign = unitNames
      .filter((other) => other !== unit.unit)
      .map((other) => validatorPartyHint(values.network, other))
      .filter((hint) => who.localParties.some((party) => party.startsWith(`${hint}::`)));
    const unique = !seenParticipants.has(who.participantId);
    seenParticipants.add(who.participantId);
    const connected = who.synchronizers.includes("global");
    const unitOk = hasOwn && foreign.length === 0 && unique && connected;
    ok = ok && unitOk;
    details.push({ unit: unit.unit, ok: unitOk, participantId: who.participantId, hasOwnOperatorParty: hasOwn, foreignOperatorParties: foreign, connectedToGlobal: connected });
    console.log(`  [${label}] ${unit.unit}: ${unitOk ? "ok" : "PROBLEM"} participant=${who.participantId.slice(0, 40)} own=${hasOwn} foreign=${foreign.length} global=${connected}`);
  }
  return { ok, details };
}

const first = await verify("after start");

// Stop and start units in turn, the hub first: a hub that comes back with new container
// addresses is what a stale uplink would not survive. Exit codes after each stop are recorded,
// because they decide what a restart policy would do when Docker restarts (experiment E3).
const svReady = async (): Promise<boolean> =>
  (
    await Promise.all([
      http(`${base(sv.ports.scan)}/api/scan/readyz`),
      http(`${base(sv.ports.svApp)}/api/sv/readyz`),
      http(`${base(sv.ports.validatorApi)}/api/validator/readyz`),
    ])
  ).every((probe) => probe.status === 200);
const candidates: { unit: RenderedUnit; ready: () => Promise<boolean> }[] = [
  { unit: sv, ready: svReady },
  ...units.map((unit) => ({ unit, ready: () => readyz(unit) })),
];
const cycleResults: { cycle: number; unit: string; seconds: number; ok: boolean; exitCodesAfterStop: Record<string, number> }[] = [];
for (let cycle = 1; cycle <= Number(values.cycles); cycle++) {
  const picked = candidates[(cycle - 1) % candidates.length];
  if (!picked) break;
  const stopped = await composeAll(picked.unit, ["stop"]);
  if (stopped.code !== 0) throw new Error(`could not stop ${picked.unit.unit}`);
  const exitCodesAfterStop = Object.fromEntries((await containerStates(picked.unit)).map((row) => [row.service, row.exitCode]));
  console.log(`  stopped ${picked.unit.unit}, exit codes: ${JSON.stringify(exitCodesAfterStop)}`);
  const result = await supervisedUp(picked.unit, picked.ready, { timeoutMs: 15 * 60 * 1000, maxRestarts: 5, label: `${picked.unit.unit} to be ready again` });
  // After a hub restart every validator has to find it again through its uplink.
  for (const candidate of candidates) {
    if (!(await candidate.ready())) {
      await supervisedUp(candidate.unit, candidate.ready, { timeoutMs: 10 * 60 * 1000, maxRestarts: 5, label: `${candidate.unit.unit} to recover` });
    }
  }
  const check = await verify(`cycle ${cycle}, restarted ${picked.unit.unit}`);
  cycleResults.push({ cycle, unit: picked.unit.unit, seconds: result.seconds, ok: check.ok, exitCodesAfterStop });
}

const memory: Record<string, { totalMiB: number; containers: unknown[] }> = {};
for (const unit of [sv, ...units]) {
  const stats = await containerStats(unit.project);
  memory[unit.unit] = { totalMiB: stats.reduce((sum, row) => sum + row.memoryMiB, 0), containers: stats };
  console.log(`  ${unit.unit}: ${memory[unit.unit]?.totalMiB} MiB`);
}

await mkdir(resultsDir, { recursive: true });
const passed = first.ok && cycleResults.every((cycle) => cycle.ok);
await writeFile(
  join(resultsDir, "e2.json"),
  JSON.stringify({ experiment: "E2", at: new Date().toISOString(), stack: stack.id, link: "uplink", count, passed, timings, supervisedRestarts, afterStart: first.details, cycles: cycleResults, memory }, null, 2) + "\n",
);
console.log(passed ? "E2 passed" : "E2 FAILED");
process.exit(passed ? 0 : 1);
