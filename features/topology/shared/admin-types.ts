// What the M3 topology routes return: synchronizer members and the topology transaction timeline,
// read through the Admin API of every running node (PLAN.md sections 8.4, 14, and 18). Our own
// types, built from the model's. Nothing here speaks a wire format.
//
// Every row says which nodes hold it, which read the same store and do not, and which could not be
// read. A failed read is unknown, never absent (PLAN.md section 2, principle 5). Reading each
// validator as well as the SV is what shows a change propagating.

import type { ObservedStatus, TopologyMappingContent, TopologyMappingKind, TopologyTransaction } from "@sandtable/model";
import type { ReadOutcome } from "./types.ts";

export const ADMIN_NODES = ["participant", "sequencer", "mediator"] as const;
export type AdminNode = (typeof ADMIN_NODES)[number];

// A node whose Admin API is read: a unit's participant, or the sv unit's sequencer or mediator.
export interface AdminReader {
  // "<unit>/<node>", unique among the readers.
  id: string;
  unit: string;
  node: AdminNode;
  // "bank-a", or "global sequencer".
  label: string;
  status: ObservedStatus;
  // How listing its stores went. "not-running" when its unit is not up, so it was not asked.
  read: ReadOutcome;
  // Keys of the stores it has (TopologyStore.key). Empty when its stores were not read.
  stores: string[];
}

// One store as the views show it. A synchronizer's store is one store however many nodes hold it;
// an authorized store belongs to one node.
export interface TopologyStore {
  // "synchronizer:<logical id>" or "authorized:<reader id>".
  key: string;
  kind: "synchronizer" | "authorized";
  synchronizerId: string | null;
  // The reader an authorized store belongs to.
  owner: string | null;
  label: string;
  // Readers that hold it, in reader order.
  readers: string[];
}

// One list call that failed: what is in that store of that kind on that node is unknown.
export interface ListFailure {
  reader: string;
  store: string;
  mapping: TopologyMappingKind;
  read: ReadOutcome;
}

// Where one row stands on the readers that hold its store. Every such reader is in exactly one list.
export interface Propagation {
  // Readers whose store holds it.
  seenBy: string[];
  // Readers whose list of that store and kind was read and does not hold it: not there yet, or
  // never.
  missingAt: string[];
  // Readers whose list failed, so whether they hold it is unknown.
  unknownAt: string[];
}

// One topology transaction, keyed by store, mapping kind, mapping key, and serial.
export interface TimelineEntry extends Propagation {
  // `${store} ${mapping} ${key} ${serial}`, unique in a timeline.
  id: string;
  store: string;
  mapping: TopologyMappingKind;
  key: string;
  serial: number;
  operation: TopologyTransaction["operation"];
  sequenced: string | null;
  validFrom: string;
  // As the first reader that holds it reports it. Null while it is in effect there.
  validUntil: string | null;
  signedBy: string[];
  hash: string;
  content: TopologyMappingContent;
  // This network's units the mapping names: participants, and the hosts of a party.
  units: string[];
  // Readers that hold the same key and serial with another hash. Expected to stay empty.
  conflicting: string[];
}

export interface TopologyTimeline {
  readAt: string;
  readers: AdminReader[];
  stores: TopologyStore[];
  // Newest first.
  entries: TimelineEntry[];
  failures: ListFailure[];
}

export type MemberRole = "sequencer" | "mediator" | "participant";

// One member of a synchronizer, from the topology state in effect on each reader.
export interface MemberRow extends Propagation {
  // `${role} ${member} ${group}`, unique in a synchronizer.
  id: string;
  role: MemberRole;
  // The member's uid as the mapping names it.
  member: string;
  // For participants: this network's unit, or a departed one. Null for a participant the network
  // does not know, and for sequencers and mediators, which the mappings name by uid only.
  unit: string | null;
  origin: "unit" | "departed" | "foreign" | "synchronizer";
  // Sequencers and mediators: "active" or "observer".
  standing: "active" | "observer" | null;
  // Mediators: the group.
  group: number | null;
  // Participants: the feature flags of its trust certificate, such as "enable-multi-synchronizer".
  featureFlags: string[];
  // The serial and start of the mapping that lists it, on the first reader that lists it.
  serial: number | null;
  since: string | null;
}

export interface SynchronizerMembers {
  synchronizerId: string;
  // Readers that hold this synchronizer's store.
  readers: string[];
  sequencers: MemberRow[];
  mediators: MemberRow[];
  participants: MemberRow[];
}

export interface TopologyMembers {
  readAt: string;
  readers: AdminReader[];
  synchronizers: SynchronizerMembers[];
  failures: ListFailure[];
}

// What an Admin API refresh returns, and what the topology/admin topic carries.
export interface AdminTopology {
  members: TopologyMembers;
  timeline: TopologyTimeline;
}
