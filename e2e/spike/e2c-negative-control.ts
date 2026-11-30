// Negative control for the naming test (PLAN.md section 6.4).
//
// A test that cannot fail proves little. This one links two skeleton validators the way
// upstream's local-SV file does, by attaching `participant` and `validator` to a shared
// network, and shows what name resolution does then. It uses its own throwaway network
// and never touches a real unit.
//
//   node e2e/spike/e2c-negative-control.ts

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkEffective, compose, composeAll, effectiveConfig } from "./lib/compose.ts";
import { resultsDir } from "./lib/paths.ts";
import { sleep } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { renderValidator, writeUnit } from "./lib/units.ts";

const stack = await readManifest("splice-0.10.3");
await ensureUpstream(stack);
// The name of the shared network is an argument, because which network Docker answers from
// turned out to depend on how the network names sort.
const sharedNetwork = process.argv[2] ?? "wb-spike-negctl";
// The hub's endpoints point at containers that do not exist. Nothing is dialed in this test.
const hub = {
  hub: "negctl",
  network: sharedNetwork,
  endpoints: [
    { name: "scan", container: "wb-spike-negctl-absent", port: 5012 },
    { name: "sv-app", container: "wb-spike-negctl-absent", port: 5014 },
    { name: "sequencer-mediator", container: "wb-spike-negctl-absent", port: 5008 },
  ],
};

const units = ["nc-a", "nc-b"].map((name, index) =>
  renderValidator({
    network: "spike",
    unit: name,
    stack,
    portBlock: 22000 + 100 * index,
    ui: false,
    resources: "small",
    hub,
    onboardingSecret: "skeleton",
    instanceNames: { SPLICE_APP_UI_NETWORK_NAME: "Splice" },
    skeleton: true,
    upstreamStyleLink: true,
  }),
);

function ipv4(text: string): string[] {
  const answer = text.slice(Math.max(0, text.indexOf("Name:")));
  return text.includes("Name:") ? [...new Set(answer.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])].filter((address) => !address.startsWith("127.")) : [];
}

async function addressOn(container: string, network: string): Promise<string> {
  const out = await runOk("docker", ["inspect", "--format", "{{json .NetworkSettings.Networks}}", container]);
  return (JSON.parse(out) as Record<string, { IPAddress: string }>)[network]?.IPAddress ?? "";
}

await run("docker", ["network", "create", sharedNetwork]);
const staticProblems: Record<string, string[]> = {};
try {
  for (const unit of units) {
    await writeUnit(unit);
    // The static check is expected to object. That is half of the control.
    staticProblems[unit.unit] = checkEffective(unit, await effectiveConfig(unit));
    const up = await compose(unit, ["up", "-d", "--remove-orphans"]);
    if (up.code !== 0) throw new Error(`${unit.unit}: compose up failed\n${up.stderr}`);
  }
  await sleep(3000);

  const observations = [];
  for (const unit of units) {
    const container = `${unit.project}-validator-1`;
    const own = await addressOn(`${unit.project}-participant-1`, `${unit.project}_splice_validator`);
    const ownShared = await addressOn(`${unit.project}-participant-1`, sharedNetwork);
    // Ask several times: when a name has several answers, which one comes first can change.
    const answers = new Set<string>();
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await run("docker", ["exec", container, "nslookup", "participant"]);
      answers.add(ipv4(result.stdout).sort().join(","));
    }
    const all = [...new Set([...answers].flatMap((answer) => answer.split(",")))].filter(Boolean);
    const foreign = all.filter((address) => address !== own && address !== ownShared);
    observations.push({ from: `${unit.unit}/validator`, ownParticipant: [own, ownShared], resolved: all, foreign });
    console.log(`${unit.unit}/validator resolves participant to [${all.join(", ")}]. Own: ${own}, ${ownShared}. Belonging to another unit: [${foreign.join(", ")}]`);
  }

  for (const [unit, problems] of Object.entries(staticProblems)) {
    console.log(`static check on ${unit}: ${problems.length} objections${problems.length > 0 ? `, first: ${problems[0]}` : ""}`);
  }
  const collided = observations.some((row) => row.foreign.length > 0);
  const staticCaught = Object.values(staticProblems).every((problems) => problems.length > 0);
  await mkdir(resultsDir, { recursive: true });
  await writeFile(join(resultsDir, `e2c-${sharedNetwork}.json`), JSON.stringify({ experiment: "E2 negative control", sharedNetwork, at: new Date().toISOString(), collided, staticCaught, staticProblems, observations }, null, 2) + "\n");
  console.log(collided ? "collision observed: a unit resolved another unit's participant" : "no collision observed in this run");
  console.log(staticCaught ? "the static check objected to both units" : "the static check missed it");
} finally {
  for (const unit of units) await composeAll(unit, ["down", "-v", "--remove-orphans"]);
  await run("docker", ["network", "rm", sharedNetwork]);
}
