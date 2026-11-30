// The shared layout (PLAN.md section 6.2): every Canton node in one process, every Splice
// app in another, one Postgres. Upstream LocalNet's files are used unmodified, with both of
// its validator roles off, and every validator is generated here.
//
// Everything in this file is pure. e12-shared.ts does the I/O.

import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ComposeTarget, EffectiveConfig } from "./compose.ts";
import { upstreamDir, workDir } from "./paths.ts";
import type { StackManifest } from "./stack.ts";
import { override, toYaml, type YamlValue } from "./yaml.ts";

export interface SharedDescription {
  network: string;
  portBase: number;
  validators: string[];
  // Validators that are not running. They keep their databases, secret, and port block,
  // and come back with the same identity when moved back to `validators`.
  parked?: string[];
}

export const AUDIENCE = "https://canton.network.global";
export const ADMIN_USER = "ledger-api-user";

// Node names upstream's own files use inside the shared processes.
const RESERVED = new Set(["sv", "app-provider", "app-user", "sequencer", "mediator", "app-sequencer", "app-mediator", "participant"]);

// Where upstream's sv role listens inside the shared containers. Upstream's files set these.
const SV_INTERNAL = {
  ledgerGrpc: 4901,
  adminGrpc: 4902,
  validatorApi: 4903,
  jsonApi: 4975,
  mediatorAdmin: 5007,
  sequencerPublic: 5008,
  sequencerAdmin: 5009,
  scan: 5012,
  svApp: 5014,
  ui: 4000,
} as const;
export type SvPorts = Record<keyof typeof SV_INTERNAL, number>;

// Host port offsets in the SV's block, block 0.
const SV_OFFSET: SvPorts = {
  ledgerGrpc: 1,
  adminGrpc: 2,
  validatorApi: 3,
  jsonApi: 75,
  mediatorAdmin: 7,
  sequencerPublic: 8,
  sequencerAdmin: 9,
  scan: 12,
  svApp: 14,
  ui: 80,
};

// A generated validator listens inside the shared containers on the same numbers it is
// published on, so its configuration and its endpoints agree.
const VALIDATOR_OFFSET = { health: 0, ledgerGrpc: 1, adminGrpc: 2, validatorApi: 3, grpcHealth: 61, jsonApi: 75 } as const;
export type ValidatorPorts = Record<keyof typeof VALIDATOR_OFFSET, number>;

const EPHEMERAL_START = 49152;
const VALID_NETWORK = /^[a-z][a-z0-9-]{0,15}$/;
const VALID_ID = /^[a-z][a-z0-9-]{0,19}$/;
// Upstream: <organization>-<function>-<enumerator>, alphanumeric parts and an integer.
const VALID_HINT = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d+$/;

export function partyHint(id: string): string {
  return `wb-${id.replace(/-/g, "")}-1`;
}

export function secretVariable(id: string): string {
  return `WB_ONBOARDING_SECRET_${id.toUpperCase().replace(/-/g, "_")}`;
}

export function svPorts(description: SharedDescription): SvPorts {
  const out = {} as SvPorts;
  for (const key of Object.keys(SV_OFFSET) as (keyof SvPorts)[]) out[key] = description.portBase + SV_OFFSET[key];
  return out;
}

export function validatorPorts(description: SharedDescription, block: number): ValidatorPorts {
  const base = description.portBase + 100 * block;
  const out = {} as ValidatorPorts;
  for (const key of Object.keys(VALIDATOR_OFFSET) as (keyof ValidatorPorts)[]) out[key] = base + VALIDATOR_OFFSET[key];
  return out;
}

// Port blocks are stable: a validator keeps its block while it exists, so adding or
// removing one never moves another's endpoints. Block 0 is the SV's.
export function assignBlocks(validators: string[], existing: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  const used = new Set<number>([0]);
  for (const id of validators) {
    const block = existing[id];
    if (block !== undefined && !used.has(block)) {
      out[id] = block;
      used.add(block);
    }
  }
  let next = 1;
  for (const id of validators) {
    if (out[id] !== undefined) continue;
    while (used.has(next)) next++;
    out[id] = next;
    used.add(next);
  }
  return out;
}

export function validateDescription(description: SharedDescription): string[] {
  const problems: string[] = [];
  if (!VALID_NETWORK.test(description.network)) problems.push(`network name "${description.network}" must be 1 to 16 lowercase letters, digits, or hyphens, starting with a letter`);
  if (!Number.isInteger(description.portBase) || description.portBase % 100 !== 0 || description.portBase < 10000) {
    problems.push(`portBase ${description.portBase} must be a multiple of 100, at least 10000`);
  }
  const seen = new Set<string>();
  for (const id of [...description.validators, ...(description.parked ?? [])]) {
    if (!VALID_ID.test(id)) problems.push(`validator id "${id}" must be 1 to 20 lowercase letters, digits, or hyphens, starting with a letter`);
    if (RESERVED.has(id)) problems.push(`validator id "${id}" is a name upstream uses for its own nodes`);
    if (seen.has(id)) problems.push(`validator id "${id}" appears twice`);
    seen.add(id);
    if (!VALID_HINT.test(partyHint(id))) problems.push(`validator id "${id}" gives the invalid party hint ${partyHint(id)}`);
  }
  const all = [...description.validators, ...(description.parked ?? [])];
  for (const other of all) {
    if (other !== all.find((id) => partyHint(id) === partyHint(other))) {
      problems.push(`validator ids that differ only by hyphens give the same party hint: ${other}`);
    }
  }
  const last = description.portBase + 100 * (all.length + 1);
  if (last > EPHEMERAL_START) problems.push(`port blocks up to ${last} reach the ephemeral port range at ${EPHEMERAL_START}`);
  return problems;
}

export interface Memory {
  cantonHeapMiB: number;
  cantonLimitMiB: number;
  spliceHeapMiB: number;
  spliceLimitMiB: number;
}

// First model from E11: about 100 MB of live heap per participant in the Canton process,
// almost nothing per app in the Splice process. Heaps leave room to collect, and limits
// leave room for class metadata, threads, and compiled code. E12 records what they come to.
export function memoryFor(validators: number): Memory {
  const participants = 1 + validators;
  const apps = 3 + validators;
  const cantonHeapMiB = Math.min(4096, Math.max(1024, 640 + 150 * participants));
  const spliceHeapMiB = Math.min(2048, Math.max(768, 640 + 32 * apps));
  return { cantonHeapMiB, cantonLimitMiB: cantonHeapMiB + 1536, spliceHeapMiB, spliceLimitMiB: spliceHeapMiB + 1536 };
}

// For pre-flight. The SV and the shared processes, plus each validator, at idle. Slightly above
// what was measured: 4.7 GB for the SV and three validators (E12), 6.9 GB for the SV and ten (E11).
export function estimateMiB(validators: number): number {
  return 4200 + 300 * validators;
}

export interface RenderedValidator {
  id: string;
  block: number;
  ports: ValidatorPorts;
  partyHint: string;
  databases: string[];
}

export interface SharedInput {
  description: SharedDescription;
  stack: StackManifest;
  blocks: Record<string, number>;
  // Validators to include, each with its onboarding secret. A validator without a secret
  // yet is left out: that is the first phase of a first start.
  included: Record<string, string>;
}

export interface GeneratedFile {
  // Relative to the network's directory.
  path: string;
  content: string;
  // Read by the daemon only, never mounted into a container.
  private: boolean;
}

export interface RenderedShared extends ComposeTarget {
  env: Record<string, string>;
  // Content hash of the generated node configuration. The configuration lives in a
  // directory named after it, so Compose sees a change exactly when the content changes.
  hash: string;
  generated: GeneratedFile[];
  sv: SvPorts;
  validators: RenderedValidator[];
  containers: { postgres: string; canton: string; splice: string; nginx: string };
  publishedPorts: number[];
  memory: Memory;
}

// Database connections. A participant opens up to max-connections + indexer parallelism + 2
// (E14). Upstream's defaults are 32 and a larger indexer pool, which is 41 or more connections
// per participant and makes Postgres the memory limit at about ten validators.
const PARTICIPANT_POOL = 8;
const PARTICIPANT_INDEXER_PARALLELISM = 2;
const SV_PARTICIPANT_POOL = 16;
const SV_PARTICIPANT_INDEXER_PARALLELISM = 4;

// Upstream's sv role is used unmodified. Both images append any ADDITIONAL_CONFIG_* variable
// after their main configuration, which is how its participant's pools are set.
export const SV_POOL_CONFIG = [
  `canton.participants.sv.storage.parameters.max-connections = ${SV_PARTICIPANT_POOL}`,
  `canton.participants.sv.parameters.ledger-api-server.indexer.ingestion-parallelism = ${SV_PARTICIPANT_INDEXER_PARALLELISM}`,
].join("\n");

function cantonConf(validators: RenderedValidator[]): string {
  const blocks = validators.map(
    (v) => `canton.participants.${v.id} = \${_participant} {
  storage.config.properties.databaseName = "participant-${v.id}"
  storage.parameters.max-connections = ${PARTICIPANT_POOL}
  parameters.ledger-api-server.indexer.ingestion-parallelism = ${PARTICIPANT_INDEXER_PARALLELISM}
  monitoring.http-health-server.port = ${v.ports.health}
  monitoring.grpc-health-server.port = ${v.ports.grpcHealth}
  http-ledger-api.port = ${v.ports.jsonApi}
  admin-api.port = ${v.ports.adminGrpc}
  ledger-api.port = ${v.ports.ledgerGrpc}
}
`,
  );
  return ["# Generated by the workbench. One participant per validator, on top of upstream's base block.\n", ...blocks].join("\n");
}

function cantonAuthConf(validators: RenderedValidator[]): string {
  const blocks = validators.map(
    (v) => `canton.participants.${v.id}.ledger-api {
  auth-services = [{
    type = unsafe-jwt-hmac-256
    target-audience = "${AUDIENCE}"
    secret = "unsafe"
  }]
  user-management-service.additional-admin-user-id = "${ADMIN_USER}"
}
`,
  );
  return ["# Generated by the workbench.\n", ...blocks].join("\n");
}

function spliceConf(validators: RenderedValidator[]): string {
  const blocks = validators.map(
    (v) => `canton.validator-apps.${v.id}-validator_backend = \${_validator_backend} {
  onboarding.secret = \${?${secretVariable(v.id)}}
  storage.config.properties.databaseName = "validator-${v.id}"
  storage.parameters.max-connections = 8
  admin-api.port = ${v.ports.validatorApi}
  participant-client {
    admin-api.client-config.port = ${v.ports.adminGrpc}
    ledger-api.client-config.port = ${v.ports.ledgerGrpc}
  }
  validator-party-hint = "${v.partyHint}"
  canton-identifier-config.participant = "${v.id}"
  domains.global.buy-extra-traffic {
    min-topup-interval = \${MIN_TRAFFIC_TOPUP_INTERVAL}
    target-throughput = \${TARGET_TRAFFIC_THROUGHPUT}
  }
}
`,
  );
  return ["# Generated by the workbench. One validator app per validator, on top of upstream's base block.\n", ...blocks].join("\n");
}

function spliceAuthConf(validators: RenderedValidator[]): string {
  const blocks = validators.map(
    (v) => `canton.validator-apps.${v.id}-validator_backend {
  participant-client {
    ledger-api.auth-config = {
      type = "self-signed"
      user = "${ADMIN_USER}"
      audience = "${AUDIENCE}"
      secret = "unsafe"
    }
    admin-api.auth-config.type = "none"
  }
  auth = {
    algorithm = "hs-256-unsafe"
    audience = "${AUDIENCE}"
    secret = "unsafe"
  }
  ledger-api-user = "${ADMIN_USER}"
  validator-wallet-users.0 = "${v.id}"
}
`,
  );
  return ["# Generated by the workbench.\n", ...blocks].join("\n");
}

function javaOptions(heapMiB: number): string {
  return `-XX:-UseCompressedOops -Xms512m -Xmx${heapMiB}m -XX:-UseBASE64Intrinsics`;
}

export function renderShared(input: SharedInput): RenderedShared {
  const description = input.description;
  const project = `wb-${description.network}`;
  const localnet = join(upstreamDir(input.stack.id), "localnet");
  const dir = join(workDir, "spike", "shared", description.network);

  const validators: RenderedValidator[] = description.validators
    .filter((id) => input.included[id] !== undefined)
    .map((id) => {
      const block = input.blocks[id];
      if (block === undefined) throw new Error(`no port block for ${id}`);
      return { id, block, ports: validatorPorts(description, block), partyHint: partyHint(id), databases: [`participant-${id}`, `validator-${id}`] };
    });

  const nodeConfig: Record<string, string> = {
    "canton/app.conf": cantonConf(validators),
    "canton/app-auth.conf": cantonAuthConf(validators),
    "splice/app.conf": spliceConf(validators),
    "splice/app-auth.conf": spliceAuthConf(validators),
  };
  const hash = createHash("sha256").update(JSON.stringify(nodeConfig)).digest("hex").slice(0, 12);
  const configDir = join(dir, "config", hash);

  const memory = memoryFor(validators.length);
  const sv = svPorts(description);
  const container = (service: string): string => `${project}-${service}`;
  const labels = (extra: Record<string, string> = {}): YamlValue => ({ "workbench.network": description.network, "workbench.layout": "shared", ...extra });
  const publish = (host: number, internal: number): string => `127.0.0.1:${host}:${internal}`;

  const cantonPorts = [
    publish(sv.ledgerGrpc, SV_INTERNAL.ledgerGrpc),
    publish(sv.adminGrpc, SV_INTERNAL.adminGrpc),
    publish(sv.jsonApi, SV_INTERNAL.jsonApi),
    publish(sv.sequencerPublic, SV_INTERNAL.sequencerPublic),
    publish(sv.sequencerAdmin, SV_INTERNAL.sequencerAdmin),
    publish(sv.mediatorAdmin, SV_INTERNAL.mediatorAdmin),
    ...validators.flatMap((v) => [publish(v.ports.ledgerGrpc, v.ports.ledgerGrpc), publish(v.ports.adminGrpc, v.ports.adminGrpc), publish(v.ports.jsonApi, v.ports.jsonApi)]),
  ];
  const splicePorts = [
    publish(sv.scan, SV_INTERNAL.scan),
    publish(sv.svApp, SV_INTERNAL.svApp),
    publish(sv.validatorApi, SV_INTERNAL.validatorApi),
    ...validators.map((v) => publish(v.ports.validatorApi, v.ports.validatorApi)),
  ];
  const nginxPorts = [publish(sv.ui, SV_INTERNAL.ui)];

  // Secrets reach the Splice process as variables, so no mounted file holds one.
  // Compose would read `$` as the start of a variable, so it is doubled.
  const secrets: Record<string, YamlValue> = {};
  for (const v of validators) secrets[secretVariable(v.id)] = (input.included[v.id] ?? "").replace(/\$/g, "$$$$");

  const services: Record<string, YamlValue> = {
    postgres: { container_name: container("postgres"), labels: labels(), ports: override([]) },
    canton: {
      container_name: container("canton"),
      restart: "no",
      labels: labels({ "workbench.config": hash }),
      mem_limit: `${memory.cantonLimitMiB}m`,
      environment: { _JAVA_OPTIONS: javaOptions(memory.cantonHeapMiB), ADDITIONAL_CONFIG_WB_SV_POOLS: SV_POOL_CONFIG },
      ports: override(cantonPorts),
      volumes: [`${join(configDir, "canton")}:/app/app-user/on:ro`],
    },
    splice: {
      container_name: container("splice"),
      restart: "no",
      labels: labels({ "workbench.config": hash }),
      mem_limit: `${memory.spliceLimitMiB}m`,
      environment: { _JAVA_OPTIONS: javaOptions(memory.spliceHeapMiB), ...secrets },
      ports: override(splicePorts),
      volumes: [`${join(configDir, "splice")}:/app/app-user/on:ro`],
    },
    nginx: { container_name: container("nginx"), restart: "no", labels: labels(), ports: override(nginxPorts) },
    "sv-web-ui": { container_name: container("sv-web-ui"), labels: labels() },
    "scan-web-ui": { container_name: container("scan-web-ui"), labels: labels() },
    "wallet-web-ui-sv": { container_name: container("wallet-web-ui-sv"), labels: labels() },
  };

  const generated: GeneratedFile[] = [
    { path: "overlay.yaml", content: toYaml({ services }), private: true },
    ...Object.entries(nodeConfig).map(([path, content]) => ({ path: join("config", hash, path), content, private: false })),
  ];

  const publishedPorts = [...cantonPorts, ...splicePorts, ...nginxPorts].map((entry) => Number(entry.split(":")[1]));

  return {
    project,
    projectDirectory: localnet,
    dir,
    files: [join(localnet, "compose.yaml"), join(localnet, "resource-constraints.yaml"), join(dir, "overlay.yaml")],
    envFiles: [join(localnet, "compose.env"), join(localnet, "env", "common.env")],
    profiles: ["sv"],
    allProfiles: ["sv"],
    env: {
      LOCALNET_DIR: localnet,
      IMAGE_TAG: input.stack.splice,
      DOCKER_NETWORK: project,
      SV_PROFILE: "on",
      // Both of upstream's validator roles are off. Their include slots stay empty,
      // and the app-user slot is where the generated configuration is mounted.
      APP_PROVIDER_PROFILE: "off",
      APP_USER_PROFILE: "off",
      // Upstream's compose file requires the variable. Only the roles that are off read it.
      PARTY_HINT: "wb-localnet-1",
      // Optional env file for alpha protocol versions. Pointing it at a missing file keeps it off.
      ALPHA_PROTOCOL_VERSION_ENV: join(dir, "alpha-protocol-off.env"),
    },
    hash,
    generated,
    sv,
    validators,
    containers: { postgres: container("postgres"), canton: container("canton"), splice: container("splice"), nginx: container("nginx") },
    publishedPorts,
    memory,
  };
}

// Checks on what was rendered, before anything is written or started.
export function validateRendered(rendered: RenderedShared): string[] {
  const problems: string[] = [];
  const internal = new Set<number>(Object.values(SV_INTERNAL));
  const seen = new Map<number, string>();
  const claim = (port: number, owner: string): void => {
    const other = seen.get(port);
    if (other !== undefined) problems.push(`port ${port} is used by both ${other} and ${owner}`);
    seen.set(port, owner);
  };
  for (const port of rendered.publishedPorts) {
    if (port < 1024 || port >= EPHEMERAL_START) problems.push(`host port ${port} is outside 1024 to ${EPHEMERAL_START - 1}`);
  }
  for (const [key, port] of Object.entries(rendered.sv)) claim(port, `sv ${key}`);
  for (const v of rendered.validators) {
    if (!VALID_HINT.test(v.partyHint)) problems.push(`${v.id}: party hint ${v.partyHint} does not have upstream's form`);
    for (const [key, port] of Object.entries(v.ports)) {
      claim(port, `${v.id} ${key}`);
      if (internal.has(port)) problems.push(`${v.id}: port ${port} is one upstream's sv role listens on`);
    }
  }
  const databases = rendered.validators.flatMap((v) => v.databases);
  if (new Set(databases).size !== databases.length) problems.push("two validators share a database name");
  return problems;
}

// Checks on the merged configuration as Compose resolves it, before every start.
export function checkSharedEffective(rendered: RenderedShared, config: EffectiveConfig): string[] {
  const problems: string[] = [];
  const allowed = new Set(rendered.publishedPorts.map(String));
  if (config.name !== rendered.project) problems.push(`project name is ${config.name}, expected ${rendered.project}`);
  for (const [name, service] of Object.entries(config.services)) {
    if (!service.container_name?.startsWith(`${rendered.project}-`)) problems.push(`${name}: container name ${service.container_name} is not scoped to the network`);
    if (service.restart !== undefined && service.restart !== "no") problems.push(`${name}: restart policy is ${service.restart}, expected no`);
    for (const port of service.ports ?? []) {
      if (port.host_ip !== "127.0.0.1") problems.push(`${name}: port ${port.published} is not bound to 127.0.0.1`);
      if (port.published === undefined || !allowed.has(String(port.published))) problems.push(`${name}: host port ${port.published} was not rendered`);
    }
  }
  for (const network of Object.values(config.networks ?? {})) {
    if (network.name !== rendered.project && !network.name.startsWith(`${rendered.project}_`)) problems.push(`network ${network.name} is not scoped to the network`);
  }
  for (const volume of Object.values(config.volumes ?? {})) {
    if (!volume.name.startsWith(`${rendered.project}_`)) problems.push(`volume ${volume.name} is not scoped to the network`);
  }
  return problems;
}
