// @sandtable/unit-sv: the sv unit kind. Upstream LocalNet's own `sv` role files run the SV
// unmodified: its participant, sequencer, mediator, SV app, Scan, and the SV's validator app. So the
// SV contributes no configuration blocks of its own, only where its nodes are published, smaller
// database pools, and its share of the memory estimate.

import type { Contribution, ContributionInput, SvUnitSpec, UnitAction, UnitKind, UnitSteps } from "@sandtable/model";
import { svBindings } from "./ports.ts";
import { probeSv } from "./probe.ts";
import { joinSteps } from "./steps.ts";

// Pools for the SV's participant, read after upstream's configuration. Upstream's role file sets 32
// connections and a large indexer pool, 71 connections in all. These sizes brought it to 35 (spike,
// F18). The node is named `sv` by upstream's role file, whatever the unit's id.
const SV_PARTICIPANT_POOL = 16;
const SV_INGESTION_PARALLELISM = 4;
export const SV_POOL_SETTINGS: readonly string[] = [
  `canton.participants.sv.storage.parameters.max-connections = ${SV_PARTICIPANT_POOL}`,
  `canton.participants.sv.parameters.ledger-api-server.indexer.ingestion-parallelism = ${SV_INGESTION_PARALLELISM}`,
];

// Pre-flight's estimate for the SV and the shared processes at idle (PLAN.md section 3).
export const SV_MEMORY_MIB = 4200;

// Connections measured with the pools above: the participant 35, the sequencer 64, and the mediator,
// Scan, the SV app, and the SV's validator app 32 each, at upstream's sizes (spike, F17 and F18).
export const SV_DATABASE_CONNECTIONS = 35 + 64 + 4 * 32;

export function contributeSv(input: ContributionInput<SvUnitSpec>): Contribution {
  return {
    // Upstream's sv role provides both, and creates the SV's databases when Postgres first starts.
    canton: null,
    splice: null,
    databases: [],
    ports: svBindings(input.portBase),
    env: {},
    additionalConfig: { canton: [...SV_POOL_SETTINGS], splice: [] },
    memoryMiB: SV_MEMORY_MIB,
    databaseConnections: SV_DATABASE_CONNECTIONS,
  };
}

export function svSteps(action: UnitAction, unit: SvUnitSpec): UnitSteps {
  switch (action) {
    case "join":
      return joinSteps(unit.id);
    case "leave":
      // A network has exactly one SV, and the spec cannot leave it out. Removing it is destroying the
      // network, which is not a unit step.
      throw new Error(`the sv unit ${unit.id} cannot leave its network. Destroying the network removes it`);
    case "seed":
      return { prepare: [], settle: [] };
  }
}

export const svKind: UnitKind<SvUnitSpec> = {
  kind: "sv",
  contribute: contributeSv,
  steps: svSteps,
  probe: probeSv,
};

export { SV_ENDPOINTS, SV_EXTRA_ENDPOINT_NAMES, svBindings } from "./ports.ts";
export { ADMIN_USER, READER_USER, readerUserStep, recordIdentityStep, waitReadyStep } from "./steps.ts";
