// Renders one unit: a generated overlay and env file next to unmodified upstream
// compose files (PLAN.md section 6.2). Rendering is pure apart from `writeUnit`.

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unitDir, upstreamDir } from "./paths.ts";
import type { StackManifest } from "./stack.ts";
import { override, toYaml, type YamlValue } from "./yaml.ts";

export interface RenderedUnit {
  network: string;
  unit: string;
  kind: "sv" | "validator";
  project: string;
  projectDirectory: string;
  dir: string;
  files: string[];
  envFiles: string[];
  // Profiles enabled for `up`. `allProfiles` is used for `stop` and `down` so nothing is left behind.
  profiles: string[];
  allProfiles: string[];
  // Named host ports, all on 127.0.0.1.
  ports: Record<string, number>;
  generated: { name: string; content: string }[];
}

export interface CommonInput {
  network: string;
  unit: string;
  stack: StackManifest;
  // First port of this unit's block of 100.
  portBlock: number;
  ui: boolean;
  resources: "small" | "upstream";
  // Multiplies every memory limit of the small profile. Used by E10 to find how low limits can go.
  memoryScale?: number;
}

const HOST = "127.0.0.1";
// Upstream uses `always`, which restarts a stopped container when Docker restarts.
// `no` is the only policy with no such ambiguity. Crashed containers are restarted by
// `supervisedUp` in compose.ts instead (PLAN.md section 7.8).
const RESTART = "no";

// Project names become container names such as wb-<network>-<unit>-sequencer-mediator-1,
// which must fit in a 63-character host name.
function checkNames(network: string, unit: string): void {
  const valid = /^[a-z][a-z0-9-]*$/;
  if (!valid.test(network) || network.length > 16) throw new Error(`invalid network name: ${network}`);
  if (!valid.test(unit) || unit.length > 20) throw new Error(`invalid unit id: ${unit}`);
}

// Offsets inside a unit's port block. They follow upstream's container ports.
const OFFSET = {
  ledgerGrpc: 1,
  adminGrpc: 2,
  validatorApi: 3,
  mediatorAdmin: 7,
  sequencerPublic: 8,
  sequencerAdmin: 9,
  scan: 12,
  svApp: 14,
  jsonApi: 75,
  ui: 80,
} as const;

function publish(hostPort: number, containerPort: number): string {
  return `${HOST}:${hostPort}:${containerPort}`;
}

function labels(input: CommonInput): YamlValue {
  return { "workbench.network": input.network, "workbench.unit": input.unit };
}

// Upstream's defaults commit 75% of the limit as initial heap and assume 8 to 12 cores.
// E1 showed that a heap sized as a share of the limit starves the rest of the JVM: after a
// collection the live heap of every SV service was 110 to 230 MB, while metaspace alone was
// 200 to 340 MB. So the heap gets a fixed size and the limit leaves room for everything else.
function jvmOptions(threads: number, heapDumps: boolean, heapMiB: number): string {
  const base = [
    "-XX:+UseG1GC",
    "-XX:+UseStringDeduplication",
    "-Xms64m",
    `-Xmx${heapMiB}m`,
    `-Dscala.concurrent.context.numThreads=${threads}`,
    `-XX:ActiveProcessorCount=${threads}`,
    "-XX:-UseBASE64Intrinsics",
  ];
  if (heapDumps) base.push("-XX:+HeapDumpOnOutOfMemoryError", "-XX:HeapDumpPath=/heap-dumps");
  return base.join(" ");
}

function envFile(vars: Record<string, string>): string {
  return (
    Object.entries(vars)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n"
  );
}

function projectName(network: string, unit: string): string {
  return `wb-${network}-${unit}`;
}

// Container limit and JVM heap in MiB for the small profile, before scaling.
interface Memory {
  limit: number;
  heap: number;
}
const SV_SMALL_MEMORY: Record<string, Memory> = {
  "sequencer-mediator": { limit: 1024, heap: 320 },
  participant: { limit: 1280, heap: 512 },
  validator: { limit: 960, heap: 448 },
  scan: { limit: 832, heap: 256 },
  "sv-app": { limit: 832, heap: 256 },
};
const VALIDATOR_SMALL_MEMORY = {
  participant: { limit: 1280, heap: 512 },
  // A validator app with a 256 MB heap dies with a Java heap error while starting.
  validator: { limit: 960, heap: 448 },
};
const DEFAULT_MEMORY: Memory = { limit: 1024, heap: 320 };

function scaled(mib: number, scale: number | undefined): number {
  return Math.round(mib * (scale ?? 1));
}

export function renderSv(input: CommonInput): RenderedUnit {
  checkNames(input.network, input.unit);
  const upstream = join(upstreamDir(input.stack.id), "sv");
  const dir = unitDir(input.network, input.unit);
  const port = (offset: number): number => input.portBlock + offset;

  const ports = {
    ledgerGrpc: port(OFFSET.ledgerGrpc),
    adminGrpc: port(OFFSET.adminGrpc),
    jsonApi: port(OFFSET.jsonApi),
    validatorApi: port(OFFSET.validatorApi),
    mediatorAdmin: port(OFFSET.mediatorAdmin),
    sequencerPublic: port(OFFSET.sequencerPublic),
    sequencerAdmin: port(OFFSET.sequencerAdmin),
    scan: port(OFFSET.scan),
    svApp: port(OFFSET.svApp),
    ui: port(OFFSET.ui),
  };

  const published: Record<string, string[]> = {
    "sequencer-mediator": [
      publish(ports.sequencerPublic, 5008),
      publish(ports.sequencerAdmin, 5009),
      publish(ports.mediatorAdmin, 5007),
    ],
    participant: [publish(ports.ledgerGrpc, 5001), publish(ports.adminGrpc, 5002), publish(ports.jsonApi, 7575)],
    validator: [publish(ports.validatorApi, 5003)],
    scan: [publish(ports.scan, 5012)],
    "sv-app": [publish(ports.svApp, 5014)],
  };

  const services: Record<string, YamlValue> = {};
  for (const [name, list] of Object.entries(published)) {
    const service: Record<string, YamlValue> = { restart: RESTART, labels: labels(input), ports: list };
    if (input.resources === "small") {
      const memory = SV_SMALL_MEMORY[name] ?? DEFAULT_MEMORY;
      service.deploy = { resources: { limits: { memory: `${scaled(memory.limit, input.memoryScale)}M` } } };
      service.environment = { JAVA_TOOL_OPTIONS: jvmOptions(4, false, scaled(memory.heap, input.memoryScale)) };
    }
    services[name] = service;
  }
  services["postgres-splice-sv"] =
    input.resources === "small"
      ? { labels: labels(input), command: ["postgres", "-c", "max_connections=500"] }
      : { labels: labels(input) };
  for (const name of ["wallet-web-ui", "sv-web-ui", "scan-web-ui"]) {
    services[name] = { labels: labels(input), profiles: ["ui"] };
  }
  services.nginx = {
    restart: RESTART,
    labels: labels(input),
    profiles: ["ui"],
    ports: override([publish(ports.ui, 8080)]),
  };

  const overlay = toYaml({ services });
  const env = envFile({ IMAGE_TAG: input.stack.splice, HOST_BIND_IP: HOST });

  return {
    network: input.network,
    unit: input.unit,
    kind: "sv",
    project: projectName(input.network, input.unit),
    projectDirectory: upstream,
    dir,
    files: [join(upstream, "compose.yaml"), join(dir, "overlay.yaml")],
    envFiles: [join(upstream, ".env"), join(dir, "unit.env")],
    profiles: input.ui ? ["ui"] : [],
    allProfiles: ["ui"],
    ports,
    generated: [
      { name: "overlay.yaml", content: overlay },
      { name: "unit.env", content: env },
    ],
  };
}

// What a hub offers to the validators that link to it.
export interface HubOffer {
  hub: string;
  // The hub network a validator's uplink joins.
  network: string;
  // Name the validator dials, the hub container that answers, and the port.
  endpoints: { name: string; container: string; port: number }[];
}

export function svOffer(sv: RenderedUnit): HubOffer {
  const container = (service: string): string => `${sv.project}-${service}-1`;
  return {
    hub: sv.unit,
    network: `${sv.project}_splice-sv-public`,
    endpoints: [
      { name: "scan", container: container("scan"), port: 5012 },
      { name: "sv-app", container: container("sv-app"), port: 5014 },
      { name: "sequencer-mediator", container: container("sequencer-mediator"), port: 5008 },
    ],
  };
}

export interface ValidatorInput extends CommonInput {
  hub: HubOffer;
  onboardingSecret: string;
  // The six UI names upstream's start.sh reads from Scan.
  instanceNames: Record<string, string>;
  // A skeleton has the same services, networks, aliases, and uplink as a real validator,
  // but its three heavy containers only sleep. It exists to test naming, not behavior.
  skeleton?: boolean;
  // Attaches participant and validator to the hub's network directly, the way upstream's
  // local-SV file does. Breaks the linking rule on purpose. Only for the negative control.
  upstreamStyleLink?: boolean;
}

// The idle image is the one upstream's own one-shot helper uses.
const SKELETON_IMAGE = "busybox:1.37.0";

function skeletonOverlay(): string {
  const idle = { image: SKELETON_IMAGE, entrypoint: ["sh", "-c", "sleep infinity"], stop_grace_period: "1s" };
  return toYaml({
    services: {
      "postgres-splice": { ...idle, user: "0", healthcheck: { test: ["CMD", "true"], interval: "2s", start_period: "0s" } },
      participant: idle,
      validator: idle,
    },
  });
}

// The uplink is a TCP proxy. On the validator's network it answers to the hub's names.
// On the hub's network it reaches the hub's containers by container name, which is unique.
// The resolver line makes nginx look names up again instead of pinning the first address.
function uplinkConfig(hub: HubOffer): string {
  const servers = hub.endpoints.map(
    (endpoint) =>
      `  server {\n    listen ${endpoint.port};\n    set $target "${endpoint.container}:${endpoint.port}";\n    proxy_pass $target;\n  }`,
  );
  return [
    "pid /tmp/nginx.pid;",
    "error_log /dev/stderr warn;",
    "events {",
    "  worker_connections 256;",
    "}",
    "stream {",
    "  resolver 127.0.0.11 valid=5s ipv6=off;",
    ...servers,
    "}",
    "",
  ].join("\n");
}

function quoted(value: string): string {
  return `"${value.replace(/(["\\$])/g, "\\$1")}"`;
}

export function renderValidator(input: ValidatorInput): RenderedUnit {
  checkNames(input.network, input.unit);
  const upstream = join(upstreamDir(input.stack.id), "validator");
  const dir = unitDir(input.network, input.unit);
  const port = (offset: number): number => input.portBlock + offset;
  // The unit id is part of the service name so the name is unique on the hub's network too.
  const uplink = `uplink-${input.unit}-${input.hub.hub}`;
  const hubNetwork = `hub-${input.hub.hub}`;

  const ports = {
    ledgerGrpc: port(OFFSET.ledgerGrpc),
    adminGrpc: port(OFFSET.adminGrpc),
    jsonApi: port(OFFSET.jsonApi),
    validatorApi: port(OFFSET.validatorApi),
    ui: port(OFFSET.ui),
  };

  const waitForUplink: YamlValue = { [uplink]: { condition: "service_started" } };
  const services: Record<string, YamlValue> = {
    "postgres-splice":
      input.resources === "small"
        ? { labels: labels(input), command: ["postgres", "-c", "max_connections=300"] }
        : { labels: labels(input) },
    participant: {
      restart: RESTART,
      labels: labels(input),
      depends_on: waitForUplink,
      ports: [publish(ports.ledgerGrpc, 5001), publish(ports.adminGrpc, 5002), publish(ports.jsonApi, 7575)],
    },
    validator: {
      restart: RESTART,
      labels: labels(input),
      depends_on: waitForUplink,
      ports: [publish(ports.validatorApi, 5003)],
    },
    "wallet-web-ui": { labels: labels(input), profiles: ["ui"] },
    "ans-web-ui": { labels: labels(input), profiles: ["ui"] },
    nginx: {
      restart: RESTART,
      labels: labels(input),
      profiles: ["ui"],
      ports: override([publish(ports.ui, 8080)]),
    },
    [uplink]: {
      image: "nginx/nginx-unprivileged:${NGINX_VERSION}",
      restart: RESTART,
      labels: labels(input),
      volumes: [`${join(dir, `uplink-${input.hub.hub}.conf`)}:/etc/nginx/nginx.conf:ro`],
      deploy: { resources: { limits: { memory: "64M" } } },
      networks: {
        splice_validator: { aliases: input.hub.endpoints.map((endpoint) => endpoint.name) },
        [hubNetwork]: {},
      },
    },
  };

  if (input.upstreamStyleLink) {
    for (const name of ["participant", "validator"]) {
      (services[name] as Record<string, YamlValue>).networks = { [hubNetwork]: {} };
    }
  }

  const overlay = toYaml({
    networks: { [hubNetwork]: { external: true, name: input.hub.network } },
    services,
  });

  // Validator party hints must have the form <company>-<role>-<number>.
  const hint = `${input.network}-${input.unit.replace(/-/g, "")}-1`;
  const address = (name: string): string => {
    const endpoint = input.hub.endpoints.find((candidate) => candidate.name === name);
    if (!endpoint) throw new Error(`hub ${input.hub.hub} does not offer ${name}`);
    return `http://${endpoint.name}:${endpoint.port}`;
  };

  // Everything upstream's start.sh would export.
  const vars: Record<string, string> = {
    IMAGE_TAG: input.stack.splice,
    HOST_BIND_IP: HOST,
    PARTICIPANT_DB_NAME: "participant",
    ENABLE_PARTICIPANT_DB_CONFLICT_CHECK: "true",
    ONBOARDING_SECRET: quoted(input.onboardingSecret),
    SPONSOR_SV_ADDRESS: address("sv-app"),
    SCAN_ADDRESS: address("scan"),
    SEQUENCER_ADDRESS: "",
    MIGRATION_ID: "",
    PARTY_HINT: hint,
    PARTICIPANT_IDENTIFIER: hint,
    CONTACT_POINT: "",
  };
  for (const [key, value] of Object.entries(input.instanceNames)) vars[key] = quoted(value);
  if (input.resources === "small") {
    const { participant, validator } = VALIDATOR_SMALL_MEMORY;
    vars.PARTICIPANT_MEMORY = `${scaled(participant.limit, input.memoryScale)}M`;
    vars.VALIDATOR_MEMORY = `${scaled(validator.limit, input.memoryScale)}M`;
    vars.PARTICIPANT_JVM_OPTS = quoted(jvmOptions(4, true, scaled(participant.heap, input.memoryScale)));
    vars.VALIDATOR_JVM_OPTS = quoted(jvmOptions(4, true, scaled(validator.heap, input.memoryScale)));
  }

  return {
    network: input.network,
    unit: input.unit,
    kind: "validator",
    project: projectName(input.network, input.unit),
    projectDirectory: upstream,
    dir,
    files: [
      join(upstream, "compose.yaml"),
      join(upstream, "compose-disable-auth.yaml"),
      join(upstream, "compose-traffic-topups.yaml"),
      join(dir, "overlay.yaml"),
      ...(input.skeleton ? [join(dir, "skeleton.yaml")] : []),
    ],
    envFiles: [join(upstream, ".env"), join(dir, "unit.env")],
    profiles: input.ui ? ["ui"] : [],
    allProfiles: ["ui"],
    ports,
    generated: [
      { name: "overlay.yaml", content: overlay },
      { name: "unit.env", content: envFile(vars) },
      { name: `uplink-${input.hub.hub}.conf`, content: uplinkConfig(input.hub) },
      ...(input.skeleton ? [{ name: "skeleton.yaml", content: skeletonOverlay() }] : []),
    ],
  };
}

export function validatorPartyHint(network: string, unit: string): string {
  return `${network}-${unit.replace(/-/g, "")}-1`;
}

export async function writeUnit(unit: RenderedUnit): Promise<void> {
  await mkdir(unit.dir, { recursive: true });
  for (const file of unit.generated) {
    // unit.env holds the onboarding secret, so it is readable by the owner only.
    // The other files are mounted into containers that run as another user and must stay readable.
    const mode = file.name.endsWith(".env") ? 0o600 : 0o644;
    const target = join(unit.dir, file.name);
    await writeFile(target, file.content, { mode });
    await chmod(target, mode);
  }
  const args = {
    project: unit.project,
    projectDirectory: unit.projectDirectory,
    files: unit.files,
    envFiles: unit.envFiles,
    profiles: unit.profiles,
    allProfiles: unit.allProfiles,
    ports: unit.ports,
  };
  await writeFile(join(unit.dir, "compose.args.json"), JSON.stringify(args, null, 2) + "\n");
}
