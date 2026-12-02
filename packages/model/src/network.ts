// What the daemon reports about a running network: `/api/network` and the `network` event topic.

import { z } from "zod";
import {
  LAYOUTS,
  OBSERVED_STATUSES,
  RUN_INTENTS,
  UNIT_ACTIVITIES,
  UNIT_KINDS,
  type LayoutName,
  type ObservedStatus,
  type RunIntent,
  type UnitActivity,
  type UnitKindName,
} from "./status.ts";
import type { AppDef } from "./spec-v2.ts";

export interface NetworkSnapshot {
  name: string;
  // Null until the network is first created.
  instanceId: string | null;
  layout: LayoutName;
  // Revision of the spec file on disk, and of the spec the running network was last brought to.
  specRevision: string;
  appliedSpecRevision: string | null;
  // When this was derived.
  observedAt: string;
  hosts: HostSnapshot[];
  units: UnitSnapshot[];
  links: LinkSnapshot[];
  // Removed unit instances, still visible on the synchronizer. A removed unit appears here only,
  // never in `units`. When its id is added again, `units` holds the new instance and this list
  // keeps the old one.
  departed: DepartedSnapshot[];
  memory: MemoryUse | null;
  // The apps the network is composed of (PLAN.md v6), each with the validators that run it and what
  // its spec declares, as the spec on disk resolves. Their validators are in `units`.
  apps: AppDef[];
}

// A process that runs units. In the shared layout: canton, splice, postgres.
export interface HostSnapshot {
  name: string;
  status: ObservedStatus;
  units: string[];
  memoryMiB: number | null;
  limitMiB: number | null;
}

export interface UnitSnapshot {
  id: string;
  // Null until the unit is first created.
  instanceId: string | null;
  kind: UnitKindName;
  status: ObservedStatus;
  // Why the status is what it is, such as the probe that fails.
  statusDetail: string | null;
  activity: UnitActivity | null;
  intent: RunIntent;
  inSpec: boolean;
  hosts: string[];
  // First port of the unit's block of 100.
  portBase: number | null;
  participantId: string | null;
  operatorParty: string | null;
  endpoints: Endpoint[];
}

// Names of the endpoints a unit kind publishes, as `PortBinding.name` and `Endpoint.name`. Node
// access finds a unit's APIs by these names.
export const ENDPOINT_NAMES = {
  // JSON Ledger API, HTTP.
  jsonApi: "json-api",
  // gRPC Ledger API and Admin API.
  ledgerApi: "ledger-api",
  adminApi: "admin-api",
  // The validator app's HTTP API.
  validatorApi: "validator-api",
  // The sv unit only: the SV app and Scan, HTTP.
  svApi: "sv-api",
  scanApi: "scan-api",
  // The sv unit only: the synchronizer's sequencer and mediator, gRPC. The Admin API work in M3
  // reads the synchronizer through them.
  sequencerPublicApi: "sequencer-public-api",
  sequencerAdminApi: "sequencer-admin-api",
  mediatorAdminApi: "mediator-admin-api",
  // The sv unit only: upstream's web server for the SV, Scan, and wallet UIs, routed by host name.
  webUi: "web-ui",
} as const;
export type EndpointName = (typeof ENDPOINT_NAMES)[keyof typeof ENDPOINT_NAMES];

export interface Endpoint {
  name: string;
  // host:port for gRPC, a URL for HTTP. Always on loopback.
  address: string;
  protocol: "http" | "grpc";
  // "none" is shown as a warning: the Admin API has no auth.
  auth: "token" | "none";
}

export interface LinkSnapshot {
  // The validator.
  from: string;
  // The synchronizer's unit.
  to: string;
  state: "connected" | "disconnected" | "unknown";
}

export interface DepartedSnapshot {
  id: string;
  instanceId: string;
  participantId: string | null;
  removedAt: string;
}

export interface MemoryUse {
  usedMiB: number;
  dockerMiB: number;
}

// Run-time schemas for what clients receive, so the web shell checks an answer or an event before a
// screen reads it. Each parses to exactly the interface above it (model.test.ts checks that the
// types are equal). Unknown fields are dropped, and a field a newer daemon adds is ignored until
// the model names it.
export const EndpointSchema = z.object({
  name: z.string(),
  address: z.string(),
  protocol: z.enum(["http", "grpc"]),
  auth: z.enum(["token", "none"]),
});

export const NetworkSnapshotSchema = z.object({
  name: z.string(),
  instanceId: z.string().nullable(),
  layout: z.enum(LAYOUTS),
  specRevision: z.string(),
  appliedSpecRevision: z.string().nullable(),
  observedAt: z.string(),
  hosts: z.array(
    z.object({
      name: z.string(),
      status: z.enum(OBSERVED_STATUSES),
      units: z.array(z.string()),
      memoryMiB: z.number().nullable(),
      limitMiB: z.number().nullable(),
    }),
  ),
  units: z.array(
    z.object({
      id: z.string(),
      instanceId: z.string().nullable(),
      kind: z.enum(UNIT_KINDS),
      status: z.enum(OBSERVED_STATUSES),
      statusDetail: z.string().nullable(),
      activity: z.enum(UNIT_ACTIVITIES).nullable(),
      intent: z.enum(RUN_INTENTS),
      inSpec: z.boolean(),
      hosts: z.array(z.string()),
      portBase: z.number().nullable(),
      participantId: z.string().nullable(),
      operatorParty: z.string().nullable(),
      endpoints: z.array(EndpointSchema),
    }),
  ),
  links: z.array(z.object({ from: z.string(), to: z.string(), state: z.enum(["connected", "disconnected", "unknown"]) })),
  departed: z.array(z.object({ id: z.string(), instanceId: z.string(), participantId: z.string().nullable(), removedAt: z.string() })),
  memory: z.object({ usedMiB: z.number(), dockerMiB: z.number() }).nullable(),
  apps: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      source: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("path"), path: z.string() }),
        z.object({ kind: z.literal("url"), url: z.string(), sha256: z.string() }),
      ]),
      validators: z.array(z.string()),
      parties: z.array(z.string()),
      users: z.array(z.string()),
      dars: z.array(z.string()),
    }),
  ),
});

export interface LogLine {
  at: string;
  host: string;
  // Set when the line could be attributed to one unit inside a shared host.
  unit: string | null;
  level: string | null;
  text: string;
}
