// Test data for this feature's tests, in the model's shapes: an SV and four validators in mixed
// states, two departed instances, and plans. Written by hand from PLAN.md sections 3, 6.5, 6.7, and
// 7.3, not recorded. Recorded fixtures come from packages/testkit.

import { ENDPOINT_NAMES, type Endpoint, type NetworkSnapshot, type Plan, type PlanStep, type UnitKindName, type UnitSnapshot } from "@sandtable/model";

export const SAMPLE_REVISION = "8c1d4e0b7f3a9e21c5d6a4b8e0f1c2d3a4b5c6d7e8f90123456789abcdef0123";
export const SAMPLE_APPLIED_REVISION = "5e2b97c1d0a4f6e8b3c2a1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0";
export const SAMPLE_DOCKER_MIB = 7834;

export function sampleEndpoints(kind: UnitKindName, portBase: number): Endpoint[] {
  const endpoints: Endpoint[] = [
    { name: ENDPOINT_NAMES.jsonApi, address: `http://127.0.0.1:${portBase + 75}`, protocol: "http", auth: "token" },
    { name: ENDPOINT_NAMES.ledgerApi, address: `127.0.0.1:${portBase + 1}`, protocol: "grpc", auth: "token" },
    { name: ENDPOINT_NAMES.adminApi, address: `127.0.0.1:${portBase + 2}`, protocol: "grpc", auth: "none" },
    { name: ENDPOINT_NAMES.validatorApi, address: `http://127.0.0.1:${portBase + 3}`, protocol: "http", auth: "token" },
  ];
  if (kind === "sv") {
    endpoints.push(
      { name: ENDPOINT_NAMES.scanApi, address: `http://127.0.0.1:${portBase + 12}`, protocol: "http", auth: "token" },
      { name: ENDPOINT_NAMES.svApi, address: `http://127.0.0.1:${portBase + 14}`, protocol: "http", auth: "token" },
    );
  }
  return endpoints;
}

export function sampleUnit(id: string, portBase: number, fields: Partial<UnitSnapshot> = {}): UnitSnapshot {
  const kind = fields.kind ?? "validator";
  return {
    id,
    instanceId: `in-${id}`,
    kind,
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton", "splice", "postgres"],
    portBase,
    participantId: `PAR::${id}::1220aa`,
    operatorParty: `${id}-validator-1::1220bb`,
    endpoints: sampleEndpoints(kind, portBase),
    ...fields,
  };
}

export function sampleNetwork(now = new Date("2026-11-30T12:00:00Z")): NetworkSnapshot {
  const units: UnitSnapshot[] = [
    sampleUnit("global", 20000, { kind: "sv", operatorParty: "DSO::1220cc" }),
    sampleUnit("bank-a", 20100),
    sampleUnit("bank-b", 20200, { status: "degraded", statusDetail: "The validator app's readiness probe fails (HTTP 503). The participant is up." }),
    sampleUnit("issuer", 20300, {
      status: "stopped",
      intent: "stopped",
      hosts: ["postgres"],
      statusDetail: "Parked: left out of the running configuration. Its databases are kept.",
    }),
    sampleUnit("market", 20400, { status: "failed", statusDetail: "Seed step “allocate party trader” failed." }),
  ];
  const hosts = ["canton", "splice", "postgres"].map((name) => ({
    name,
    status: "running" as const,
    units: units.filter((unit) => unit.hosts.includes(name)).map((unit) => unit.id),
    memoryMiB: name === "canton" ? 1800 : name === "splice" ? 1410 : 1225,
    limitMiB: name === "canton" ? 4096 : name === "splice" ? 3072 : 2048,
  }));
  return {
    name: "demo",
    instanceId: "nw-3f9c2a71",
    layout: "shared",
    specRevision: SAMPLE_REVISION,
    appliedSpecRevision: SAMPLE_APPLIED_REVISION,
    observedAt: now.toISOString(),
    hosts,
    units,
    links: [
      { from: "bank-a", to: "global", state: "connected" },
      { from: "bank-b", to: "global", state: "connected" },
      { from: "issuer", to: "global", state: "disconnected" },
      { from: "market", to: "global", state: "connected" },
    ],
    departed: [
      // Removed and added again under the same id: the old instance keeps its license on the SV.
      { id: "bank-b", instanceId: "in-bank-b-old", participantId: "PAR::bank-b::1220dd", removedAt: "2026-11-29T10:00:00Z" },
      { id: "broker", instanceId: "in-broker", participantId: "PAR::broker::1220ee", removedAt: "2026-11-30T09:00:00Z" },
    ],
    memory: { usedMiB: 4785, dockerMiB: SAMPLE_DOCKER_MIB },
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
        parties: [],
        users: [],
        dars: ["https://example.com/dex/dex-1.0.0.dar"],
      },
    ],
  };
}

function step(id: string, cls: PlanStep["class"], title: string, fields: Partial<PlanStep> = {}): PlanStep {
  return {
    id,
    class: cls,
    title,
    unit: null,
    interrupts: null,
    loses: null,
    state: cls === "safe" ? "pending" : "awaiting-approval",
    detail: null,
    ...fields,
  };
}

// Adds validators in one plan with one restart of the shared processes.
export function sampleAddPlan(ids: readonly string[] = ["bank-c"], fields: Partial<Plan> = {}): Plan {
  const steps: PlanStep[] = [
    ...ids.map((id, i) => step(`s${i + 1}`, "safe", `Issue an onboarding secret from global`, { unit: id })),
    step(`s${ids.length + 1}`, "safe", "Render the new configuration and validate it"),
    step(`s${ids.length + 2}`, "disruptive", "Restart the shared processes with the new configuration", {
      interrupts: "global, bank-a, bank-b, and market until they are ready again",
    }),
    step(`s${ids.length + 3}`, "safe", "Wait until every node is ready, or roll back to the last ready configuration"),
  ];
  return {
    id: "plan-0008",
    title: `Add validator ${ids.join(", ")}`,
    specRevision: SAMPLE_REVISION,
    createdAt: "2026-11-30T12:00:00Z",
    state: "awaiting-approval",
    steps,
    restart: { hosts: ["canton", "splice"], expectedSeconds: 90, stepId: `s${ids.length + 2}` },
    memory: { beforeMiB: 5100, afterMiB: 5100 + 300 * ids.length, limitMiB: SAMPLE_DOCKER_MIB },
    adds: [...ids],
    removes: [],
    ...fields,
  };
}

// Removes one validator: a restart, then a destructive step that names what it deletes.
export function sampleRemovePlan(id = "bank-a", fields: Partial<Plan> = {}): Plan {
  return {
    id: "plan-0009",
    title: `Remove validator ${id}`,
    specRevision: SAMPLE_REVISION,
    createdAt: "2026-11-30T12:05:00Z",
    state: "awaiting-approval",
    steps: [
      step("s1", "safe", "Render the new configuration and validate it"),
      step("s2", "disruptive", "Restart the shared processes with the new configuration", { interrupts: "every running node until they are ready again" }),
      step("s3", "safe", "Wait until every node is ready, or roll back to the last ready configuration"),
      step("s4", "destructive", `Drop the databases of ${id} and forget its onboarding secret and port block`, {
        unit: id,
        loses: `the databases participant-${id} and validator-${id}, the onboarding secret of ${id}, and its port block 20100–20199`,
      }),
    ],
    restart: { hosts: ["canton", "splice"], expectedSeconds: 90, stepId: "s2" },
    memory: { beforeMiB: 5100, afterMiB: 4800, limitMiB: SAMPLE_DOCKER_MIB },
    adds: [],
    removes: [id],
    ...fields,
  };
}
