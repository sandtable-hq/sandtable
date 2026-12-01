// Experiment E16 (PLAN.md section 18, phase A0): containers reaching ports published on 127.0.0.1
// through host.docker.internal. It matters for phase A5, where an example's own services (a backend,
// PQS) run in containers from the example's Compose file and must reach the validators' APIs, which
// the shared layout publishes on 127.0.0.1 only, and Sandtable's own servers, which listen on
// 127.0.0.1 only (the daemon, and each app's gateway).
//
// From four throwaway containers, on the default bridge and on qual-a0's own Docker network (its
// real name is read from the canton host's container at run time), each without and with
// `--add-host host.docker.internal:host-gateway`, it asks host.docker.internal for:
//   (a) bank-a's JSON Ledger API, a port Docker publishes on 127.0.0.1 (GET /v2/version, no token)
//   (b) the daemon's port, a Node server on 127.0.0.1 (GET /api/network)
//   (c) the hello app's gateway port, a Node server on 127.0.0.1 (GET /sandtable/app.json)
// The daemon and the gateway accept only the Host headers 127.0.0.1:<port> and localhost:<port>, so
// (b) and (c) are asked twice: with Host host.docker.internal:<port>, as a service would send it, and
// with Host 127.0.0.1:<port>.
//
// Questions, one test and one finding each:
//   engine           which Docker engine ran the probes (Docker Desktop or not, OS, version)
//   resolves         does host.docker.internal resolve without --add-host, and with it
//   published-port   (a)
//   daemon-port      (b)
//   gateway-port     (c)
//
// What it starts: four containers, one after another, each `docker run --rm --pull never`, named
// st-qual-a0-e16-<variant>-<run>, limited to 64 MB, from the stack's canton image that qual-a0's canton
// host already runs (read from that container, so nothing is pulled), with bash as the entrypoint.
// Each runs a short bash script and exits; nothing else is created or removed. About 1 minute once
// qual-a0 is up. Reads Docker with `docker version`, `docker info`, and `docker inspect` of qual-a0's
// canton container and of the image.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e16-host-ports.qual.ts
// or with the others: npm run qualify -- experiments.
//
// Sources: e2e/harness/faults.ts (the shared layout names containers st-<network>-<host>);
// layouts/shared/src/upstream.ts (the hosts are postgres, canton, splice); upstream LocalNet's
// compose.yaml in the pinned files (the canton service runs `bash /app/health-check.sh`, and every
// port is published on ${HOST_BIND_IP:-127.0.0.1}); the canton image's labels (Digital Asset's base
// image, variant "full") and github.com/canton-network/canton-base-images VARIANTS_QUICKREF.md (full:
// glibc, busybox with every applet, bash, JDK); apps/daemon/src/security.ts and
// features/apps/server/gateway.ts (the Host headers each accepts).
//
// Assumes, where nothing has checked it yet:
//   - the canton image runs bash as its entrypoint for a user it allows (it runs as "nonroot"); if
//     not, each probe fails with Docker's message and the findings say so
//   - qual-a0's canton container is attached to exactly the network its project made; if it has
//     several, the first by name is used and all are recorded

import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { hostContainer } from "../harness/faults.ts";
import {
  engineAnswer,
  engineFrom,
  networksOf,
  parseProbeOutput,
  portAnswer,
  portOf,
  probeContainerName,
  probeScript,
  resolveAnswer,
  runArgs,
  type EngineInfo,
  type ProbeTarget,
  type Variant,
} from "./e16-host-ports.ts";
import { A0_NETWORK, A0_UNITS, openA0Network, type A0Network } from "./network.ts";

const run = Date.now().toString(36);
const MEMORY_MB = 64;
const PROBE_TIMEOUT_MS = 120_000;

let net: A0Network;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function docker(args: readonly string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", [...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`docker ${args[0] ?? ""} failed: ${(stderr || error.message).trim().slice(0, 500)}`));
      else resolve(stdout);
    });
  });
}

async function answerWith(question: string, asked: string, work: () => Promise<{ answer: string; evidence: unknown }>): Promise<void> {
  let found: { answer: string; evidence: unknown };
  try {
    found = await work();
  } catch (error) {
    await net?.record({ question, asked, answer: `Not answered: ${messageOf(error)}`, resolved: false });
    throw error;
  }
  await net.record({ question, asked, answer: found.answer, resolved: true, evidence: found.evidence });
}

before(async () => {
  net = await openA0Network("E16");
});

after(async () => {
  await net?.close();
});

interface Probes {
  image: string;
  network: string;
  networks: string[];
  ports: { jsonApi: number; daemon: number; gateway: number };
  variants: Variant[];
}

let probing: Promise<Probes> | null = null;

// Runs the four probe containers once; every test reads their results.
function probes(): Promise<Probes> {
  probing ??= (async (): Promise<Probes> => {
    const container = hostContainer(A0_NETWORK, "canton");
    const image = (await docker(["inspect", "--format", "{{.Config.Image}}", container])).trim();
    const networks = networksOf(JSON.parse(await docker(["inspect", "--format", "{{json .NetworkSettings.Networks}}", container])) as unknown);
    const network = networks[0];
    if (image === "" || network === undefined) throw new Error(`${container} has no image or no network: ${image}, ${networks.join(", ")}`);
    // The image is local: --pull never would fail otherwise, and nothing is downloaded either way.
    await docker(["image", "inspect", "--format", "{{.Id}}", image]);

    const ports = { jsonApi: portOf(net.endpoint(A0_UNITS.a, "json-api").address), daemon: portOf(net.suite.daemon.url), gateway: portOf(net.gateway) };
    const targets: ProbeTarget[] = [
      { label: "json-api", port: ports.jsonApi, path: "/v2/version", hosts: [`host.docker.internal:${ports.jsonApi}`] },
      { label: "daemon", port: ports.daemon, path: "/api/network", hosts: [`host.docker.internal:${ports.daemon}`, `127.0.0.1:${ports.daemon}`] },
      { label: "gateway", port: ports.gateway, path: "/sandtable/app.json", hosts: [`host.docker.internal:${ports.gateway}`, `127.0.0.1:${ports.gateway}`] },
    ];
    const script = probeScript(targets);
    const plans: { id: string; where: string; network: string | null; addHost: boolean }[] = [
      { id: "bridge", where: "the default bridge", network: null, addHost: false },
      { id: "bridge-gw", where: "the default bridge", network: null, addHost: true },
      { id: "net", where: `${A0_NETWORK}'s network`, network, addHost: false },
      { id: "net-gw", where: `${A0_NETWORK}'s network`, network, addHost: true },
    ];
    const variants: Variant[] = [];
    for (const plan of plans) {
      const name = probeContainerName(A0_NETWORK, run, plan.id);
      try {
        const stdout = await docker(runArgs({ name, image, network: plan.network, addHost: plan.addHost, memoryMB: MEMORY_MB, script }), PROBE_TIMEOUT_MS);
        variants.push({ id: plan.id, where: plan.where, addHost: plan.addHost, output: parseProbeOutput(stdout), failed: null });
      } catch (error) {
        // The probe's own container, if it is still there: it was started with --rm, so this stops it
        // and Docker removes it.
        await docker(["kill", name], 30_000).catch(() => undefined);
        variants.push({ id: plan.id, where: plan.where, addHost: plan.addHost, output: null, failed: messageOf(error) });
      }
    }
    return { image, network, networks, ports, variants };
  })();
  return probing;
}

const evidenceOf = (found: Probes, target: string | null): unknown => ({
  image: found.image,
  network: found.network,
  networks: found.networks,
  ports: found.ports,
  variants: found.variants.map((variant) => ({
    id: variant.id,
    where: variant.where,
    addHost: variant.addHost,
    failed: variant.failed,
    resolved: variant.output?.resolved ?? null,
    resolvedBy: variant.output?.resolvedBy ?? null,
    lines: (variant.output?.lines ?? []).filter((line) => target === null || line.target === target),
  })),
});

test("engine: which Docker engine ran the probes", async () => {
  await answerWith("engine", "Which Docker engine ran these probes: Docker Desktop or not, which OS, which version?", async () => {
    const version = JSON.parse(await docker(["version", "--format", "{{json .}}"])) as unknown;
    const info = JSON.parse(await docker(["info", "--format", "{{json .}}"])) as unknown;
    const engine: EngineInfo = engineFrom(version, info);
    return { answer: engineAnswer(engine), evidence: { engine, host: { platform: process.platform, arch: process.arch } } };
  });
});

test("resolves: does host.docker.internal resolve without --add-host, and with it", async () => {
  await answerWith(
    "resolves",
    "Does host.docker.internal resolve in a container on the default bridge and on the network's own Docker network, without --add-host host.docker.internal:host-gateway and with it?",
    async () => {
      const found = await probes();
      if (found.variants.every((variant) => variant.output === null))
        throw new Error(`every probe failed: ${found.variants.map((variant) => variant.failed).join("; ")}`);
      return { answer: resolveAnswer(found.variants), evidence: evidenceOf(found, null) };
    },
  );
});

async function portQuestion(question: string, asked: string, target: string, what: string, loopback: (found: Probes) => string | null): Promise<void> {
  await answerWith(question, asked, async () => {
    const found = await probes();
    if (found.variants.every((variant) => variant.output === null))
      throw new Error(`every probe failed: ${found.variants.map((variant) => variant.failed).join("; ")}`);
    return { answer: portAnswer(target, what, found.variants, loopback(found)), evidence: evidenceOf(found, target) };
  });
}

test("published-port: a port Docker publishes on 127.0.0.1 (bank-a's JSON Ledger API)", async () => {
  await portQuestion(
    "published-port",
    "Can a container reach a port Docker publishes on 127.0.0.1, bank-a's JSON Ledger API, at host.docker.internal:<port>?",
    "json-api",
    "Bank-a's JSON Ledger API, published by Docker on 127.0.0.1",
    () => null,
  );
});

test("daemon-port: the daemon's port, a Node server on 127.0.0.1", async () => {
  await portQuestion(
    "daemon-port",
    "Can a container reach the daemon's port, a Node server listening on 127.0.0.1, at host.docker.internal:<port>?",
    "daemon",
    "The daemon, a Node server on 127.0.0.1",
    (found) => `127.0.0.1:${found.ports.daemon}`,
  );
});

test("gateway-port: the hello app's gateway port, a Node server on 127.0.0.1", async () => {
  await portQuestion(
    "gateway-port",
    "Can a container reach the hello app's gateway, a Node server listening on 127.0.0.1, at host.docker.internal:<port>?",
    "gateway",
    "The hello app's gateway, a Node server on 127.0.0.1",
    (found) => `127.0.0.1:${found.ports.gateway}`,
  );
});
