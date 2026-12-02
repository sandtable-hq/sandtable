// Holds a network open for the steps that attach to a running daemon (topology, deploy, ledger, the
// Admin API, watch mode, offline, and the network suite). The runner starts it as a child process in
// a process group of its own; it brings the network up through the control API and prints one JSON
// line on stdout with the daemon's address and session token, which the runner passes to those steps
// in their environment and never writes down. When the runner writes "close" on stdin, or stdin ends,
// it stops the network keeping its data (unless SANDTABLE_QUAL_KEEP is 1) and the daemon, and prints
// {"closed":true}.
//
//   node e2e/a0/host.ts qual-a0 | qual-net
//
// qual-a0 is opened with openA0Network, exactly as the experiments open it, so it is the same
// network, folder, and daemon state, without an experiment name, so it records no findings. qual-net is the network suite's: an SV, whose spec is written the first time and
// never rewritten, so the validators that suite leaves stay in it. Its bring-up refuses a plan that
// would remove anything, since that deletes data.

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { SPEC_API_VERSION, apiVersionOf, coreRoutes, networkFileOf, type NetworkSpecInput } from "@sandtable/model";
import { buildNetworkFile, buildSpecInput, validSpec } from "@sandtable/testkit";
import { qualificationContext } from "../harness/context.ts";
import { approveWaiting, waitForNetwork, waitForPlan } from "../harness/control.ts";
import { MINUTE, PLAN_TIMEOUT, openSuiteAt, type Suite } from "../harness/suite.ts";
import { openA0Network } from "../experiments/network.ts";
import { HOSTS, type HostId } from "./steps.ts";

export interface HostReady {
  ready: true;
  network: string;
  url: string;
  token: string;
  // The copy of the example the network runs from, for qual-a0.
  projectDir: string | null;
}

async function openSpecHost(id: HostId): Promise<{ suite: Suite; projectDir: null }> {
  const host = HOSTS[id];
  const ctx = qualificationContext(host.network.suite);
  const specPath = join(ctx.root, host.network.spec);
  await mkdir(ctx.workdir, { recursive: true });
  const exists = await access(specPath).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const options = { name: host.network.name, portBase: host.network.portBase, validators: [], stack: ctx.stack };
    validSpec(buildSpecInput(options));
    await writeFile(specPath, `${JSON.stringify(buildNetworkFile(options), null, 2)}\n`);
  } else {
    // One an earlier run wrote at sandtable/v1, which Sandtable no longer reads: the same network as
    // v2, keeping the validators the network suite added to it.
    const written = JSON.parse(await readFile(specPath, "utf8")) as unknown;
    if (apiVersionOf(written) === SPEC_API_VERSION) await writeFile(specPath, `${JSON.stringify(networkFileOf(written as NetworkSpecInput), null, 2)}\n`);
  }
  const suite = await openSuiteAt(host.network.suite, specPath);
  try {
    const client = suite.daemon.client;
    const plan = await client.call(coreRoutes.planFromSpec);
    if (plan.removes.length > 0)
      throw new Error(`bringing ${host.network.name} up would remove ${plan.removes.join(", ")}, which deletes their data, so it was not approved`);
    const done = await waitForPlan(client, (await approveWaiting(client, plan)).id, PLAN_TIMEOUT);
    if (done.state !== "done") throw new Error(`bringing ${host.network.name} up ended ${done.state}`);
    await waitForNetwork(
      client,
      `${host.network.name} to run`,
      (snapshot) =>
        snapshot.units.filter((unit) => unit.inSpec && unit.intent === "running").every((unit) => unit.status === "running" && unit.activity === null),
      10 * MINUTE,
    );
    return { suite, projectDir: null };
  } catch (error) {
    await suite.close();
    throw error;
  }
}

async function main(id: string): Promise<void> {
  if (!(id in HOSTS)) throw new Error(`no host ${id}. Hosts: ${Object.keys(HOSTS).join(", ")}`);
  const host = HOSTS[id as HostId];
  let close: () => Promise<void>;
  let ready: HostReady;
  if (host.opener === "a0") {
    const net = await openA0Network();
    close = () => net.close();
    ready = { ready: true, network: host.network.name, url: net.suite.daemon.url, token: net.suite.daemon.token, projectDir: net.projectDir };
  } else {
    const { suite } = await openSpecHost(host.id);
    close = () => suite.close();
    ready = { ready: true, network: host.network.name, url: suite.daemon.url, token: suite.daemon.token, projectDir: null };
  }
  process.stdout.write(`${JSON.stringify(ready)}\n`);
  console.error(`${host.network.name} is up; waiting for close`);

  await new Promise<void>((resolve) => {
    const lines = createInterface({ input: process.stdin });
    lines.on("line", (line) => {
      if (line.trim() === "close") resolve();
    });
    lines.on("close", () => resolve());
  });
  console.error(`closing ${host.network.name}`);
  await close();
  process.stdout.write(`${JSON.stringify({ closed: true })}\n`);
}

main(process.argv[2] ?? "").then(
  () => process.exit(0),
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.stdout.write(`${JSON.stringify({ ready: false, error: message })}\n`);
    process.exit(1);
  },
);
