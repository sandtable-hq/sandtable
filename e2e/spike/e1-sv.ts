// Experiment E1 (PLAN.md section 18): the sv unit alone.
//
// Builds the unit from the upstream SV compose file plus one generated overlay,
// checks the merged configuration, starts it, and records ready times and memory.
//
//   node e2e/spike/e1-sv.ts --config-only     render and validate, start nothing
//   node e2e/spike/e1-sv.ts                    render, validate, pull, start, measure
//   node e2e/spike/e1-sv.ts --down             stop and delete the unit, including its data
//
// Options: --network <name> (default spike), --port-base <n> (default 20000),
//          --ui, --resources small|upstream (default small)

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkEffective, compose, composeAll, containerStates, containerStats, effectiveConfig, supervisedUp } from "./lib/compose.ts";
import { resultsDir } from "./lib/paths.ts";
import { http, sleep, waitFor } from "./lib/probe.ts";
import { runOk } from "./lib/sh.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { renderSv, writeUnit } from "./lib/units.ts";

const { values } = parseArgs({
  options: {
    "config-only": { type: "boolean", default: false },
    down: { type: "boolean", default: false },
    ui: { type: "boolean", default: false },
    network: { type: "string", default: "spike" },
    "port-base": { type: "string", default: "20000" },
    resources: { type: "string", default: "small" },
    "memory-scale": { type: "string", default: "1" },
    stack: { type: "string", default: "splice-0.10.3" },
  },
});

const stack = await readManifest(values.stack);
const upstream = await ensureUpstream(stack);
console.log(`upstream files: ${upstream.verified.length} verified, ${upstream.fetched.length} fetched`);

const unit = renderSv({
  network: values.network,
  unit: "global",
  stack,
  portBlock: Number(values["port-base"]),
  ui: values.ui,
  resources: values.resources === "upstream" ? "upstream" : "small",
  memoryScale: Number(values["memory-scale"]),
});
await writeUnit(unit);

if (values.down) {
  console.log(`removing ${unit.project} and its data`);
  const result = await composeAll(unit, ["down", "-v", "--remove-orphans"], { live: true });
  process.exit(result.code);
}

const config = await effectiveConfig(unit);
const problems = checkEffective(unit, config);
console.log(`merged config: ${Object.keys(config.services).length} active services (${Object.keys(config.services).sort().join(", ")})`);
if (problems.length > 0) {
  console.error("the merged configuration breaks unit rules:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log("merged config passes the unit rules");
if (values["config-only"]) process.exit(0);

// Pre-flight: Docker reachable and how much memory its VM has.
const info = JSON.parse(await runOk("docker", ["info", "--format", "{{json .}}"])) as { MemTotal: number; NCPU: number; ServerVersion: string };
const vmGiB = info.MemTotal / 1073741824;
console.log(`docker ${info.ServerVersion}: ${vmGiB.toFixed(1)} GiB, ${info.NCPU} CPUs`);

const base = (port: number): string => `http://127.0.0.1:${port}`;
const timings: Record<string, number> = {};

let started = Date.now();
const pull = await compose(unit, ["pull", "--quiet"], { live: true });
if (pull.code !== 0) throw new Error("image pull failed");
timings.pullSeconds = Math.round((Date.now() - started) / 1000);
console.log(`images present after ${timings.pullSeconds}s`);

started = Date.now();
const instanceNamesUrl = `${base(unit.ports.scan ?? 0)}/api/scan/v0/splice-instance-names`;
// Ready means every app of the unit answers, not only Scan. The SV's own validator app is the last to come up.
const readyUrls = [
  instanceNamesUrl,
  `${base(unit.ports.svApp ?? 0)}/api/sv/readyz`,
  `${base(unit.ports.validatorApi ?? 0)}/api/validator/readyz`,
];
const allReady = async (): Promise<boolean> => (await Promise.all(readyUrls.map((url) => http(url)))).every((probe) => probe.status === 200);
const supervised = await supervisedUp(unit, allReady, {
  timeoutMs: 15 * 60 * 1000,
  maxRestarts: 5,
  label: "the sv unit to be ready",
});
const scanReady = { value: await http(instanceNamesUrl) };
timings.scanReadySeconds = supervised.seconds;
console.log(`sv unit ready after ${timings.scanReadySeconds}s with ${supervised.restarts.length} supervised restarts: ${scanReady.value.body.slice(0, 160)}`);

const secret = await waitFor(
  "the SV to hand out an onboarding secret",
  async () => {
    const probe = await http(`${base(unit.ports.svApp ?? 0)}/api/sv/v0/devnet/onboard/validator/prepare`, { method: "POST" });
    return probe.status === 200 && probe.body.length > 0 ? probe : undefined;
  },
  10 * 60 * 1000,
);
timings.secretReadySeconds = Math.round((Date.now() - started) / 1000);
console.log(`onboarding secret available after ${timings.secretReadySeconds}s (${secret.value.body.length} characters)`);

// Which readiness endpoints exist. This settles the paths tagged [M0] in the plan.
const readiness = await Promise.all(
  [
    `${base(unit.ports.scan ?? 0)}/api/scan/readyz`,
    `${base(unit.ports.scan ?? 0)}/api/scan/livez`,
    `${base(unit.ports.svApp ?? 0)}/api/sv/readyz`,
    `${base(unit.ports.validatorApi ?? 0)}/api/validator/readyz`,
    `${base(unit.ports.jsonApi ?? 0)}/readyz`,
    `${base(unit.ports.jsonApi ?? 0)}/livez`,
    `${base(unit.ports.jsonApi ?? 0)}/v2/version`,
  ].map((url) => http(url)),
);
for (const probe of readiness) console.log(`  ${probe.status}  ${probe.url}`);

// Let the JVMs settle before reading memory.
console.log("settling for 60s before measuring memory");
await sleep(60000);
const stats = await containerStats(unit.project);
const totalMiB = stats.reduce((sum, row) => sum + row.memoryMiB, 0);
for (const row of stats) console.log(`  ${String(row.memoryMiB).padStart(5)} MiB of ${String(row.limitMiB).padStart(5)}  ${row.name}`);
console.log(`total ${totalMiB} MiB across ${stats.length} containers`);

const containers = await containerStates(unit);

await mkdir(resultsDir, { recursive: true });
const result = {
  experiment: "E1",
  at: new Date().toISOString(),
  stack: stack.id,
  resources: values.resources,
  memoryScale: Number(values["memory-scale"]),
  ui: values.ui,
  dockerVmGiB: Number(vmGiB.toFixed(1)),
  timings,
  supervisedRestarts: supervised.restarts,
  instanceNames: scanReady.value.body,
  readiness: readiness.map((probe) => ({ url: probe.url, status: probe.status })),
  memory: { totalMiB, containers: stats },
  containers,
};
await writeFile(join(resultsDir, "e1.json"), JSON.stringify(result, null, 2) + "\n");
console.log(`results written to ${join(resultsDir, "e1.json")}`);
