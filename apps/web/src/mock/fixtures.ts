// Mock data in the model's shapes: an SV and four validators in mixed states, and two departed
// validators. Shaped after PLAN.md sections 3, 6.2, 6.5, 6.7, and 7.3. Not recorded from a real
// network: real fixtures come from packages/testkit. scenario.ts adds the plan the mock starts with.

import { ENDPOINT_NAMES, type Endpoint, type HostSnapshot, type NetworkSnapshot, type UnitKindName, type UnitSnapshot } from "@sandtable/model";

const LOOPBACK = "127.0.0.1";

/** The endpoints a unit publishes, at the port offsets of PLAN.md section 6.5. The Admin API has no auth. */
export function unitEndpoints(kind: UnitKindName, portBase: number): Endpoint[] {
  const endpoints: Endpoint[] = [
    { name: ENDPOINT_NAMES.jsonApi, address: `http://${LOOPBACK}:${portBase + 75}`, protocol: "http", auth: "token" },
    { name: ENDPOINT_NAMES.ledgerApi, address: `${LOOPBACK}:${portBase + 1}`, protocol: "grpc", auth: "token" },
    { name: ENDPOINT_NAMES.adminApi, address: `${LOOPBACK}:${portBase + 2}`, protocol: "grpc", auth: "none" },
    { name: ENDPOINT_NAMES.validatorApi, address: `http://${LOOPBACK}:${portBase + 3}`, protocol: "http", auth: "token" },
  ];
  if (kind === "sv") {
    endpoints.push(
      { name: ENDPOINT_NAMES.scanApi, address: `http://${LOOPBACK}:${portBase + 12}`, protocol: "http", auth: "token" },
      { name: ENDPOINT_NAMES.svApi, address: `http://${LOOPBACK}:${portBase + 14}`, protocol: "http", auth: "token" },
    );
  }
  return endpoints;
}

/** A made-up fingerprint: the same id always gives the same one. */
export function fingerprint(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193) >>> 0;
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hash = Math.imul(hash ^ (hash >>> 13), 0x5bd1e995) >>> 0;
    hex += hash.toString(16).padStart(8, "0");
  }
  return `1220${hex.slice(0, 64)}`;
}

export function participantIdOf(unit: string, instanceId: string): string {
  return `PAR::${unit}::${fingerprint(instanceId)}`;
}

export function operatorPartyOf(unit: string, instanceId: string): string {
  return `${unit}-validator-1::${fingerprint(`${instanceId}/party`)}`;
}

export function instanceIdOf(unit: string, portBase: number): string {
  return `ui-${unit}-${portBase.toString(16)}`;
}

function validator(id: string, portBase: number, fields: Partial<Omit<UnitSnapshot, "id" | "kind" | "portBase" | "endpoints">>): UnitSnapshot {
  const instanceId = instanceIdOf(id, portBase);
  return {
    id,
    instanceId,
    kind: "validator",
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton", "splice", "postgres"],
    portBase,
    participantId: participantIdOf(id, instanceId),
    operatorParty: operatorPartyOf(id, instanceId),
    endpoints: unitEndpoints("validator", portBase),
    ...fields,
  };
}

/** Docker Desktop's VM on the reference machine: 7.65 GiB (PLAN.md section 3). */
export const DOCKER_LIMIT_MIB = Math.round(7.65 * 1024);

/** Memory limits of the shared hosts. */
export const HOST_LIMITS_MIB: Readonly<Record<string, number>> = { canton: 4096, splice: 3072, postgres: 2048 };

/** nginx and the web UIs next to the shared hosts. */
const OTHER_CONTAINERS_MIB = 350;

/**
 * Memory the shared hosts use, after the spike's measurements (PLAN.md section 3): each participant
 * costs about 100 MB in the Canton process, little in the Splice process, and about 135 MB of
 * Postgres for its databases. A host that is restarting has no reading, so it is unknown, and so is
 * the total.
 */
export function withMemory(network: NetworkSnapshot): NetworkSnapshot {
  const runs = (host: string) => network.units.filter((u) => u.hosts.includes(host)).length;
  const base: Record<string, number> = {
    canton: 1400 + 100 * runs("canton"),
    splice: 1250 + 40 * runs("splice"),
    postgres: 550 + 135 * runs("postgres"),
  };
  const hosts: HostSnapshot[] = network.hosts.map((host) => ({
    ...host,
    memoryMiB: host.status === "running" || host.status === "degraded" ? (base[host.name] ?? null) : null,
    limitMiB: HOST_LIMITS_MIB[host.name] ?? null,
  }));
  const readings = hosts.map((h) => h.memoryMiB);
  const known = readings.every((m): m is number => m !== null);
  return {
    ...network,
    hosts,
    memory: known ? { usedMiB: readings.reduce((sum, m) => sum + m, 0) + OTHER_CONTAINERS_MIB, dockerMiB: DOCKER_LIMIT_MIB } : null,
  };
}

/** Hosts in the shared layout, with the units each one runs. */
export function hostsFor(units: readonly UnitSnapshot[]): HostSnapshot[] {
  return ["canton", "splice", "postgres"].map((name) => ({
    name,
    status: "running",
    units: units.filter((u) => u.hosts.includes(name)).map((u) => u.id),
    memoryMiB: null,
    limitMiB: null,
  }));
}

export const INITIAL_REVISION = "8c1d4e0b7f3a9e21c5d6a4b8e0f1c2d3a4b5c6d7e8f90123456789abcdef0123";

export function initialNetwork(now: Date): NetworkSnapshot {
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const global: UnitSnapshot = {
    id: "global",
    instanceId: instanceIdOf("global", 20000),
    kind: "sv",
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton", "splice", "postgres"],
    portBase: 20000,
    participantId: participantIdOf("global", instanceIdOf("global", 20000)),
    operatorParty: `DSO::${fingerprint("dso")}`,
    endpoints: unitEndpoints("sv", 20000),
  };
  const units: UnitSnapshot[] = [
    global,
    validator("bank-a", 20100, {}),
    validator("bank-b", 20200, {
      status: "degraded",
      statusDetail: "The validator app's readiness probe fails (HTTP 503). The participant is up.",
    }),
    validator("issuer", 20300, {
      status: "stopped",
      intent: "stopped",
      hosts: ["postgres"],
      statusDetail: "Parked: left out of the running configuration. Its databases are kept.",
    }),
    validator("market", 20400, {
      status: "failed",
      statusDetail: "Seed step “allocate party trader” failed. Retry it or decide what to do.",
    }),
  ];
  return withMemory({
    name: "demo",
    instanceId: "nw-3f9c2a71",
    layout: "shared",
    specRevision: INITIAL_REVISION,
    appliedSpecRevision: "5e2b97c1d0a4f6e8b3c2a1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0",
    observedAt: now.toISOString(),
    hosts: hostsFor(units),
    units,
    links: [
      { from: "bank-a", to: "global", state: "connected" },
      { from: "bank-b", to: "global", state: "connected" },
      { from: "issuer", to: "global", state: "disconnected" },
      { from: "market", to: "global", state: "connected" },
    ],
    departed: [
      // Removed and added again under the same id: the old instance keeps its license on the SV.
      { id: "bank-b", instanceId: "ui-bank-b-old-4e84", participantId: participantIdOf("bank-b", "ui-bank-b-old-4e84"), removedAt: hoursAgo(26) },
      { id: "broker", instanceId: "ui-broker-4f4c", participantId: participantIdOf("broker", "ui-broker-4f4c"), removedAt: hoursAgo(3) },
    ],
    memory: null,
    // Two apps (PLAN.md v6): a token registry on issuer and a DEX on market. bank-a and bank-b hold
    // the parties who use them, and belong to no app.
    apps: [
      {
        id: "registry",
        title: "Token registry",
        source: { kind: "path", path: "../registry/sandtable.app.json" },
        validators: ["issuer"],
        parties: ["carol"],
        users: ["issuer-app"],
        dars: ["../registry/dist/registry-1.0.0.dar"],
      },
      {
        id: "dex",
        title: "DEX",
        source: { kind: "url", url: "https://example.com/dex/sandtable.app.json", sha256: "4f1d9c2b7e6a5d4c3b2a19f8e7d6c5b4a3928170f6e5d4c3b2a1908f7e6d5c4b" },
        validators: ["market"],
        parties: ["dex-operator"],
        users: ["dex-app"],
        dars: ["https://example.com/dex/dex-1.0.0.dar"],
      },
    ],
  });
}

/** PLAN.md section 3: 4200 MiB for the SV and the shared overhead, 300 MiB per running validator, as the shared layout estimates it. */
export function estimateMiB(runningValidators: number): number {
  return 4200 + 300 * runningValidators;
}
