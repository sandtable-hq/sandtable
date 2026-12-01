// What the topology routes return: party hosting and the vetting matrix, read from the Ledger API
// of every running unit (PLAN.md sections 14 and 18, M2). Our own types, built from the model's
// domain types. Nothing here speaks a wire format.
//
// A read that fails is unknown, never absent (PLAN.md section 2, principle 5). So every unit carries
// how its read went, a party lists the units where its hosting is unknown, and a vetting cell is
// "unknown" with a reason whenever the evidence does not settle it.

import type { ObservedStatus, UnitKindName } from "@sandtable/model";

// How reading one unit went. "not-running": not read, because the unit's status says its node is
// not up (absent, creating, removing, stopped, departed).
export const READ_STATES = ["ok", "unreachable", "unauthorized", "failed", "not-running"] as const;
export type ReadState = (typeof READ_STATES)[number];

export interface ReadOutcome {
  state: ReadState;
  // Null when the read worked. Otherwise the node's error message, or the unit's status.
  detail: string | null;
}

// One unit with a participant: the sv unit or a validator.
export interface UnitRead {
  unit: string;
  kind: UnitKindName;
  status: ObservedStatus;
  // From the node when it answered, otherwise what the network snapshot recorded. Null when neither knows.
  participantId: string | null;
  // Reading the parties it knows.
  parties: ReadOutcome;
  // Reading its package store, for package names and where a package was uploaded.
  packages: ReadOutcome;
  // How many parties it hosts. Null when its parties could not be read.
  hosted: number | null;
}

// ---------------------------------------------------------------------------------------------
// Party hosting

export interface PartyRow {
  party: string;
  // The part of the id before "::", which is the hint the party was allocated with.
  hint: string;
  // The alias state records for this party id, and the unit it records it on.
  alias: string | null;
  aliasOn: string | null;
  // Whether the spec declares that alias on that unit. False for parties made in the UI or CLI, and
  // for parties without an alias. Null when the spec could not be read.
  inSpec: boolean | null;
  // The unit whose validator app acts as this party.
  operatorOf: string | null;
  // Units whose participant reports the party as local, in network order.
  hostedOn: string[];
  // Units that were not read or whose read failed, so whether they host it is unknown.
  unknownOn: string[];
}

export interface PartyHosting {
  readAt: string;
  units: UnitRead[];
  parties: PartyRow[];
}

// ---------------------------------------------------------------------------------------------
// The vetting matrix

// One column: a participant on a synchronizer.
export interface VettingColumn {
  // Unique among the columns.
  key: string;
  participantId: string | null;
  // The unit, for this network's units and departed ones. Null for a participant the network does not know.
  unit: string | null;
  origin: "unit" | "departed" | "foreign";
  // Null only when no vetting could be read, so no synchronizer is known.
  synchronizerId: string | null;
  label: string;
}

// "not-vetted" is stated only on positive evidence: the participant's vetting record on that
// synchronizer was read and does not list the package.
export type VettingCell = { kind: "vetted" } | { kind: "not-vetted" } | { kind: "unknown"; reason: string };

export interface VettingRow {
  packageId: string;
  name: string | null;
  version: string | null;
  // Units whose package store holds it, which is where its DAR was uploaded. Only units whose
  // packages were read count: see UnitRead.packages.
  uploadedTo: string[];
  // One per column, in column order.
  cells: VettingCell[];
}

// A participant whose vetting was asked for, in the order they were tried.
export interface VettingAttempt {
  unit: string;
  read: ReadOutcome;
}

// Where the two sources do not agree about one participant on one synchronizer. Usually a topology
// change that has reached one participant and not the other yet.
export interface VettingDisagreement {
  participantId: string;
  synchronizerId: string;
  // Package ids only the source, or only the check, lists as vetted. A participant missing from
  // one of them has all its packages on the other side.
  onlySource: string[];
  onlyCheck: string[];
}

export interface VettingMatrix {
  readAt: string;
  // Any participant reports the vetting of every participant on its synchronizers (spike, F19). The
  // matrix is read from one, and checked against a second when one answers.
  source: string | null;
  check: string | null;
  attempts: VettingAttempt[];
  disagreements: VettingDisagreement[];
  synchronizers: string[];
  columns: VettingColumn[];
  rows: VettingRow[];
  units: UnitRead[];
}

// What a refresh returns, and what the topology/snapshot topic carries.
export interface TopologySnapshot {
  parties: PartyHosting;
  vetting: VettingMatrix;
}
