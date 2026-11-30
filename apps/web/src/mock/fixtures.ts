// Mock data: an SV and four validators in mixed states, and one pending plan
// that adds a validator and restarts the shared processes. Shaped after
// PLAN.md sections 3, 6.2, 6.5, 6.7, and 7.3. Not recorded from a real
// network: real fixtures come from packages/testkit.

import type { Endpoint, NetworkSnapshot, Plan, UnitSnapshot } from "../provisional-contracts.ts";

/** Port offsets from PLAN.md section 6.5. */
export function participantEndpoints(portBase: number): Endpoint[] {
  return [
    { name: "JSON Ledger API", address: `http://127.0.0.1:${portBase + 75}`, protocol: "http", auth: "token" },
    { name: "Ledger API", address: `127.0.0.1:${portBase + 1}`, protocol: "grpc", auth: "token" },
    { name: "Admin API", address: `127.0.0.1:${portBase + 2}`, protocol: "grpc", auth: "none" },
  ];
}

function validator(id: string, portBase: number, fields: Partial<Omit<UnitSnapshot, "id" | "kind" | "portBase" | "endpoints">>): UnitSnapshot {
  return {
    id,
    instanceId: `ui-${id}-${portBase.toString(16)}`,
    kind: "validator",
    status: "running",
    statusDetail: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton", "splice", "postgres"],
    portBase,
    endpoints: participantEndpoints(portBase),
    ...fields,
  };
}

export function initialNetwork(now: Date): NetworkSnapshot {
  const units: UnitSnapshot[] = [
    {
      id: "global",
      instanceId: "ui-global-4e20",
      kind: "sv",
      status: "running",
      statusDetail: null,
      intent: "running",
      inSpec: true,
      hosts: ["canton", "splice", "postgres"],
      portBase: 20000,
      endpoints: participantEndpoints(20000),
    },
    validator("bank-a", 20100, {}),
    validator("bank-b", 20200, {
      status: "degraded",
      statusDetail: "The validator app's readiness probe fails (HTTP 503). The participant is up.",
    }),
    validator("issuer", 20300, {
      status: "stopped",
      intent: "stopped",
      hosts: [],
      statusDetail: "Parked: left out of the running configuration. Its databases are kept.",
    }),
    validator("market", 20400, {
      status: "failed",
      statusDetail: "Seed step “allocate party trader” failed. Retry it or decide what to do.",
    }),
  ];
  const running = units.filter((u) => u.intent === "running").map((u) => u.id);
  return {
    name: "demo",
    instanceId: "nw-3f9c2a71",
    layout: "shared",
    specRevision: "rev-8c1d4e",
    observedAt: now.toISOString(),
    hosts: [
      { name: "canton", status: "running", units: running },
      { name: "splice", status: "running", units: running },
      { name: "postgres", status: "running", units: units.map((u) => u.id) },
    ],
    units,
    links: [
      { from: "bank-a", to: "global", state: "connected" },
      { from: "bank-b", to: "global", state: "connected" },
      { from: "issuer", to: "global", state: "disconnected" },
      { from: "market", to: "global", state: "connected" },
    ],
  };
}

/** PLAN.md section 3: 4.2 GB for the SV and the shared overhead, 0.3 GB per running validator. */
export function estimateMiB(runningValidators: number): number {
  return Math.round((4.2 + 0.3 * runningValidators) * 1024);
}

/** Docker Desktop's VM on the reference machine: 7.65 GiB. */
export const DOCKER_LIMIT_MIB = Math.round(7.65 * 1024);

export function initialPlan(now: Date): Plan {
  return {
    id: "plan-0007",
    title: "Add validator bank-c",
    specRevision: "rev-8c1d4e",
    createdAt: now.toISOString(),
    state: "awaiting-approval",
    steps: [
      {
        id: "s1",
        class: "safe",
        title: "Issue an onboarding secret from global",
        unit: "bank-c",
        interrupts: null,
        loses: null,
        state: "pending",
      },
      {
        id: "s2",
        class: "safe",
        title: "Render the new configuration and validate it",
        unit: null,
        interrupts: null,
        loses: null,
        state: "pending",
      },
      {
        id: "s3",
        class: "safe",
        title: "Create the databases participant-bank-c and validator-bank-c",
        unit: "bank-c",
        interrupts: null,
        loses: null,
        state: "pending",
      },
      {
        id: "s4",
        class: "disruptive",
        title: "Restart the shared processes with the new configuration",
        unit: null,
        interrupts: "global, bank-a, bank-b, and market until they are ready again",
        loses: null,
        state: "awaiting-approval",
      },
      {
        id: "s5",
        class: "safe",
        title: "Wait until every node is ready, or roll back to the last ready configuration",
        unit: null,
        interrupts: null,
        loses: null,
        state: "pending",
      },
    ],
    restart: { hosts: ["canton", "splice"], expectedSeconds: 90, stepId: "s4" },
    memory: { beforeMiB: estimateMiB(3), afterMiB: estimateMiB(4), limitMiB: DOCKER_LIMIT_MIB },
    adds: ["bank-c"],
    removes: [],
  };
}
