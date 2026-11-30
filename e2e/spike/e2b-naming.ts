// Experiment E2, naming half (PLAN.md section 6.4): do units built from the same
// upstream file ever resolve each other's services?
//
// That is a property of Docker networking, not of what runs in the containers. So this
// test uses skeleton validators: the same upstream compose files, overlay, networks,
// aliases, and uplink as a real validator, with the three heavy containers replaced by
// an idle image. Several of them fit next to a real SV and a real validator on a laptop.
//
// Every container is then asked directly what each name resolves to.
//
//   node e2e/spike/e2b-naming.ts --count 3     needs the sv unit running (E1)
//   node e2e/spike/e2b-naming.ts --count 3 --down

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkEffective, compose, composeAll, containerStates, effectiveConfig } from "./lib/compose.ts";
import { resultsDir } from "./lib/paths.ts";
import { http, sleep } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { renderSv, renderValidator, svOffer, writeUnit, type RenderedUnit } from "./lib/units.ts";

const { values } = parseArgs({
  options: {
    down: { type: "boolean", default: false },
    count: { type: "string", default: "3" },
    network: { type: "string", default: "spike" },
    "port-base": { type: "string", default: "20000" },
    stack: { type: "string", default: "splice-0.10.3" },
  },
});

const stack = await readManifest(values.stack);
await ensureUpstream(stack);
const portBase = Number(values["port-base"]);
const sv = renderSv({ network: values.network, unit: "global", stack, portBlock: portBase, ui: false, resources: "small" });
const hub = svOffer(sv);
const names = Array.from({ length: Number(values.count) }, (_, index) => `sk-${String.fromCharCode(97 + index)}`);

const skeletons: RenderedUnit[] = names.map((name, index) =>
  renderValidator({
    network: values.network,
    unit: name,
    stack,
    // Skeleton blocks start well above the blocks real validators use.
    portBlock: portBase + 1000 + 100 * index,
    ui: false,
    resources: "small",
    hub,
    onboardingSecret: "skeleton",
    instanceNames: { SPLICE_APP_UI_NETWORK_NAME: "Splice" },
    skeleton: true,
  }),
);

if (values.down) {
  for (const unit of skeletons) {
    await writeUnit(unit);
    console.log(`removing ${unit.project}`);
    await composeAll(unit, ["down", "-v", "--remove-orphans"]);
  }
  process.exit(0);
}

if ((await http(`http://127.0.0.1:${sv.ports.scan}/api/scan/readyz`)).status !== 200) {
  throw new Error("the sv unit is not ready. Run E1 first.");
}

for (const unit of skeletons) {
  await writeUnit(unit);
  const problems = checkEffective(unit, await effectiveConfig(unit));
  if (problems.length > 0) throw new Error(`${unit.unit}: merged configuration breaks unit rules:\n  ${problems.join("\n  ")}`);
  const up = await compose(unit, ["up", "-d", "--remove-orphans"]);
  if (up.code !== 0) throw new Error(`${unit.unit}: compose up failed\n${up.stderr}`);
}
await sleep(3000);
for (const unit of skeletons) {
  const down = (await containerStates(unit)).filter((row) => row.state !== "running" && row.service !== "chown-domain-upgrade-dump");
  if (down.length > 0) throw new Error(`${unit.unit}: not running: ${JSON.stringify(down)}`);
}
console.log(`${skeletons.length} skeleton validators are up: ${names.join(", ")}`);

// Address of every container on every network it is attached to.
async function addresses(container: string): Promise<Record<string, string>> {
  const out = await runOk("docker", ["inspect", "--format", "{{json .NetworkSettings.Networks}}", container]);
  const networks = JSON.parse(out) as Record<string, { IPAddress: string }>;
  return Object.fromEntries(Object.entries(networks).map(([network, value]) => [network, value.IPAddress]));
}

function ipv4(text: string): string[] {
  return [...new Set(text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])].filter((address) => !address.startsWith("127."));
}

// What a name resolves to, as seen from inside a container. Skeleton containers have
// busybox's nslookup. The real images are asked through getent.
async function resolve(container: string, name: string, tool: "nslookup" | "getent"): Promise<{ addresses: string[]; note?: string }> {
  if (tool === "nslookup") {
    const result = await run("docker", ["exec", container, "nslookup", name]);
    const answer = result.stdout.slice(Math.max(0, result.stdout.indexOf("Name:")));
    return { addresses: result.stdout.includes("Name:") ? ipv4(answer) : [] };
  }
  const result = await run("docker", ["exec", container, "getent", "ahosts", name]);
  if (result.code === 127 || /not found|executable file/.test(result.stderr)) return { addresses: [], note: "no getent in image" };
  return { addresses: ipv4(result.stdout) };
}

interface Check {
  from: string;
  name: string;
  expected: string[];
  got: string[];
  ok: boolean;
  note?: string;
}
const checks: Check[] = [];

function record(from: string, name: string, expected: string[], got: { addresses: string[]; note?: string }): void {
  const ok = got.note === undefined && got.addresses.length === expected.length && expected.every((address) => got.addresses.includes(address));
  checks.push({ from, name, expected, got: got.addresses, ok, ...(got.note ? { note: got.note } : {}) });
}

// 1. Inside every skeleton: its own names resolve to its own containers, and the hub's
//    names resolve to its own uplink. Exactly one answer each.
for (const unit of skeletons) {
  const privateNetwork = `${unit.project}_splice_validator`;
  const container = (service: string): string => `${unit.project}-${service}-1`;
  const own: Record<string, string> = {};
  for (const service of ["participant", "validator", "postgres-splice"]) {
    own[service] = (await addresses(container(service)))[privateNetwork] ?? "";
  }
  const uplinkService = `uplink-${unit.unit}-${hub.hub}`;
  const uplinkAddress = (await addresses(container(uplinkService)))[privateNetwork] ?? "";
  for (const from of ["participant", "validator"]) {
    for (const [service, address] of Object.entries(own)) {
      record(`${unit.unit}/${from}`, service, [address], await resolve(container(from), service, "nslookup"));
    }
    for (const endpoint of hub.endpoints) {
      record(`${unit.unit}/${from}`, endpoint.name, [uplinkAddress], await resolve(container(from), endpoint.name, "nslookup"));
    }
  }
}

// 2. Inside the hub: the SV's services that sit on both SV networks still resolve
//    `participant` and `validator` to the SV's own containers, with validators attached.
const svPrivate = `${sv.project}_splice-sv-private`;
const svOwn: Record<string, string> = {};
for (const service of ["participant", "validator", "postgres-splice-sv"]) {
  svOwn[service] = (await addresses(`${sv.project}-${service}-1`))[svPrivate] ?? "";
}
for (const from of ["scan", "sv-app", "sequencer-mediator"]) {
  for (const [service, address] of Object.entries(svOwn)) {
    record(`global/${from}`, service, [address], await resolve(`${sv.project}-${from}-1`, service, "getent"));
  }
}

// 3. Traffic: from every skeleton, the hub is reachable through that skeleton's uplink.
interface Reach {
  from: string;
  target: string;
  ok: boolean;
  detail: string;
}
const reach: Reach[] = [];
for (const unit of skeletons) {
  const from = `${unit.project}-validator-1`;
  for (const [target, url] of [
    ["scan", "http://scan:5012/api/scan/readyz"],
    ["sv-app", "http://sv-app:5014/api/sv/readyz"],
  ] as const) {
    const result = await run("docker", ["exec", from, "wget", "-q", "-T", "5", "-O", "/dev/null", url]);
    reach.push({ from: `${unit.unit}/validator`, target, ok: result.code === 0, detail: result.code === 0 ? "HTTP 200" : result.stderr.trim().slice(0, 120) });
  }
  const tcp = await run("docker", ["exec", from, "nc", "-z", "-w", "3", "sequencer-mediator", "5008"]);
  reach.push({ from: `${unit.unit}/validator`, target: "sequencer-mediator", ok: tcp.code === 0, detail: tcp.code === 0 ? "TCP open" : "TCP closed" });
}

const failedChecks = checks.filter((check) => !check.ok);
const failedReach = reach.filter((row) => !row.ok);
console.log(`name resolution: ${checks.length - failedChecks.length} of ${checks.length} checks have exactly the expected single answer`);
for (const check of failedChecks) console.log(`  PROBLEM ${check.from} resolves ${check.name} to [${check.got.join(", ")}], expected [${check.expected.join(", ")}] ${check.note ?? ""}`);
console.log(`reachability through uplinks: ${reach.length - failedReach.length} of ${reach.length}`);
for (const row of failedReach) console.log(`  PROBLEM ${row.from} cannot reach ${row.target}: ${row.detail}`);

await mkdir(resultsDir, { recursive: true });
const passed = failedChecks.length === 0 && failedReach.length === 0;
await writeFile(join(resultsDir, "e2b.json"), JSON.stringify({ experiment: "E2 naming", at: new Date().toISOString(), skeletons: names, passed, checks, reach }, null, 2) + "\n");
console.log(passed ? "E2 naming passed" : "E2 naming FAILED");
process.exit(passed ? 0 : 1);
