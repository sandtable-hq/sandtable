// What Sandtable reads and changes through the Canton Admin API, in its own types (PLAN.md
// sections 4, 6.7, 8.4, and 14). The Admin API is gRPC; packages/canton-client is the only code that
// speaks it. The interfaces that return these types are in nodes.ts.
//
// Topology rows are keyed by store, mapping kind, mapping key, and serial (PLAN.md section 8.4).

// The topology mappings Sandtable reads. Each is listed per store with its own call.
export const TOPOLOGY_MAPPING_KINDS = [
  "namespace-delegation",
  "owner-to-key",
  "synchronizer-trust-certificate",
  "vetted-packages",
  "party-to-participant",
  "mediator-state",
  "sequencer-state",
  "synchronizer-parameters",
] as const;
export type TopologyMappingKind = (typeof TOPOLOGY_MAPPING_KINDS)[number];

// A topology store on one node. Every node has its authorized store, which holds what its own
// topology manager authorized. A node on a synchronizer also has that synchronizer's store, which
// holds what the synchronizer sequenced; every node on the synchronizer ends up with the same
// content there. `physical` says whether the node named the store by the physical synchronizer id
// (which adds the protocol version and a serial to the logical id) rather than the logical one.
export type TopologyStoreRef =
  { kind: "authorized" } | { kind: "synchronizer"; synchronizerId: string; physical: boolean } | { kind: "temporary"; name: string };

// A stable string for a store, for keys and filters: "authorized", "synchronizer:<id>", or
// "temporary:<name>". The authorized stores of two nodes have the same key, so a caller that mixes
// nodes adds the node to it.
export function topologyStoreKey(store: TopologyStoreRef): string {
  switch (store.kind) {
    case "authorized":
      return "authorized";
    case "synchronizer":
      return `synchronizer:${store.synchronizerId}`;
    case "temporary":
      return `temporary:${store.name}`;
  }
}

export interface TopologyQuery {
  store: TopologyStoreRef;
  mapping: TopologyMappingKind;
  // Narrows the list on the node, by the field the Admin API filters that kind by: the namespace
  // for namespace delegations, the owner's uid for owner-to-key mappings, the participant's uid for
  // trust certificates, the participant for vetted packages, the party for party-to-participant
  // mappings, and the synchronizer id for sequencer and mediator states and synchronizer parameters.
  // Absent or empty: no filter.
  filter?: string;
  // "head": only what is in effect now. "history": every transaction the store holds, those that
  // were replaced or removed included. Defaults to "head".
  time?: "head" | "history";
  // Proposals, which still lack signatures, instead of accepted transactions. Defaults to false.
  proposals?: boolean;
}

// How a participant hosts a party, per participant (the Admin API's ParticipantPermission).
export type HostingPermission = "submission" | "confirmation" | "observation";

// Where a participant is in taking up a party, in forward order. Stacks whose mapping has only an
// onboarding flag report "onboarding" or "active".
export type HostingState = "nominated" | "freezing" | "onboarding" | "active";

// A party-to-participant mapping a participant proposes (TopologyManagerWriteService.Authorize):
// the party's hosts with their permissions, and its threshold. It takes effect once the party's owner
// and every new host have proposed the same mapping with the same serial, one more than the serial
// in effect (PLAN.md milestone B).
export interface HostingProposal {
  // The synchronizer's store, as the proposing participant names it.
  store: TopologyStoreRef;
  party: string;
  serial: number;
  threshold: number;
  // By participant uid, name::namespace.
  hosts: { participant: string; permission: HostingPermission }[];
}

export type NamespaceRestriction =
  | { kind: "all" }
  | { kind: "all-but-namespace-delegations" }
  // Only these mapping kinds, named as upstream names them, such as "PARTY_TO_PARTICIPANT".
  | { kind: "only"; mappings: string[] };

export interface TopologyKey {
  purpose: "signing" | "encryption";
  // A sha256 of the key's bytes, in hex, computed by Sandtable to tell keys apart. It is not
  // Canton's key fingerprint.
  digest: string;
  // For signing keys, what the key may sign, such as "namespace" or "protocol".
  usage: string[];
}

// What one mapping says, in our own words. Member, participant, and synchronizer ids are as the node
// writes them.
export type TopologyMappingContent =
  | { kind: "namespace-delegation"; namespace: string; target: TopologyKey; restriction: NamespaceRestriction }
  | { kind: "owner-to-key"; member: string; keys: TopologyKey[] }
  // Feature flags are lowercase with hyphens, such as "enable-multi-synchronizer".
  | { kind: "synchronizer-trust-certificate"; participant: string; synchronizerId: string; featureFlags: string[] }
  // Validity bounds are ledger effective times. Null is unbounded.
  | { kind: "vetted-packages"; participant: string; packages: { packageId: string; validFrom: string | null; validUntil: string | null }[] }
  | {
      kind: "party-to-participant";
      party: string;
      threshold: number;
      participants: { participant: string; permission: HostingPermission; state: HostingState }[];
    }
  | { kind: "mediator-state"; synchronizerId: string; group: number; threshold: number; active: string[]; observers: string[] }
  | { kind: "sequencer-state"; synchronizerId: string; threshold: number; active: string[]; observers: string[] }
  // The synchronizer's dynamic parameters, of which Sandtable reads the traffic ones. The listing does
  // not name the synchronizer, so it is the one of the store. `traffic` is null when the synchronizer
  // has no traffic control.
  | { kind: "synchronizer-parameters"; synchronizerId: string; traffic: TrafficParameters | null };

// A synchronizer's traffic control parameters (PLAN.md sections 4, Traffic, and 17). In bytes.
export interface TrafficParameters {
  // The free allowance: base traffic refills up to this amount over `baseAccumulationSeconds`.
  maxBaseTrafficAmount: number;
  baseAccumulationSeconds: number;
  // Each recipient adds this many ten-thousandths of an envelope's size to its cost.
  readVsWriteScalingFactor: number;
  // Added to every event's cost. 0 when the synchronizer does not set it.
  baseEventCost: number;
  // A participant's confirmation response to the mediator costs nothing.
  freeConfirmationResponses: boolean;
  // A member without traffic is refused. When false, costs are counted but nothing is refused.
  enforceRateLimiting: boolean;
}

// One topology transaction as a node's store holds it.
export interface TopologyTransaction {
  store: TopologyStoreRef;
  mapping: TopologyMappingKind;
  // What the mapping is unique by (upstream's UNIQUE(...) for each kind), as one string. A later
  // serial with the same key replaces an earlier one.
  key: string;
  serial: number;
  operation: "add-replace" | "remove";
  // True when it was listed as a proposal: it still lacks signatures.
  proposal: boolean;
  // When the synchronizer sequenced it, and the effective times it is valid between. Times are RFC
  // 3339 in UTC with microseconds. `validUntil` is null while it is in effect. `sequenced` is null
  // when the node does not report it.
  sequenced: string | null;
  validFrom: string;
  validUntil: string | null;
  // The transaction's hash, in hex.
  hash: string;
  // Fingerprints of the keys that signed it.
  signedBy: string[];
  content: TopologyMappingContent;
}

export type ComponentHealth = "ok" | "degraded" | "failed" | "fatal";

// A node's own status report: the Admin API's status service.
export interface AdminNodeStatus {
  // "not-initialized": the node runs but waits for its identity or topology.
  state: "running" | "not-initialized";
  // The node's unique identifier. Null before it is initialized.
  uid: string | null;
  // The version the node reports for its own binary.
  version: string;
  // False for a passive replica.
  active: boolean;
  uptimeSeconds: number | null;
  // Synchronizers it is connected to, by physical id, with their health. Empty for a node that is
  // not initialized.
  synchronizers: { physicalSynchronizerId: string; healthy: boolean | null }[];
  components: { name: string; health: ComponentHealth | null; description: string | null }[];
}

// One synchronizer a participant has registered, and whether it is connected now (PLAN.md section 14,
// synchronizer links).
export interface SynchronizerConnection {
  // The participant's local name for it. Connecting and disconnecting go by alias.
  alias: string;
  // Logical and physical ids. Null when the participant does not report them, such as for a
  // synchronizer it has never connected to.
  synchronizerId: string | null;
  physicalSynchronizerId: string | null;
  connected: boolean;
  // Null when it is not connected.
  healthy: boolean | null;
  // When true, the participant does not connect on its own after a restart.
  manualConnect: boolean;
  // The registration's status. Only "active" can connect.
  status: "active" | "inactive" | "migrating" | "upgrading" | "unknown";
  // Sequencer endpoints from its connection configuration, such as "http://sequencer:5008".
  sequencers: string[];
}

// A member's traffic on one synchronizer, as of `at` (PLAN.md sections 4, Traffic, and 17). In bytes.
// A count past Number.MAX_SAFE_INTEGER is that number: Splice gives the SV's participant and mediator
// unlimited extra traffic, which the sequencer reports as such a count.
export interface TrafficState {
  synchronizerId: string;
  extraTrafficPurchased: number;
  extraTrafficConsumed: number;
  baseTrafficRemainder: number;
  // What was deducted at `at`. 0 when nothing was consumed at that moment.
  lastConsumedCost: number;
  at: string;
  // Serial of the top-up that set the purchased amount. Null before any.
  serial: number | null;
}

// A member's traffic as the sequencer reports it (SequencerAdministrationService.TrafficControlState):
// participants and mediators, by member id, such as "PAR::name::namespace".
export interface MemberTraffic extends Omit<TrafficState, "synchronizerId"> {
  member: string;
}

// One envelope of a sequenced event, as the sequencer charged it (PLAN.md section 17). The sequencer
// reports the cost and the hashes of the views the envelope carries, not its size or recipients.
export interface EnvelopeTraffic {
  cost: number;
  // In hex. Empty for an envelope that carries no view, such as the mediator's informee message.
  viewHashes: string[];
}

// The traffic of one sequenced event (SequencerTrafficInspectionService.GetTrafficSummaries). A
// transaction's record time is the sequencing time of its confirmation request (spike, F27).
export interface TrafficSummary {
  sequencingTime: string;
  // What the sender paid. The envelopes add up to it, plus the base event cost.
  totalCost: number;
  envelopes: EnvelopeTraffic[];
}

// One view of a confirmed transaction, as the mediator saw it.
export interface VerdictView {
  // The view's index in the transaction, as the mediator numbers it.
  id: number;
  // In hex: the hash the sequencer reports on the view's envelope.
  hash: string;
  informees: string[];
  confirmingParties: { parties: string[]; threshold: number }[];
  subViews: number[];
}

// The mediator's verdict on a confirmation request (MediatorInspectionService.Verdicts).
export interface MediatorVerdict {
  updateId: string;
  // The request's sequencing time, which is the transaction's record time.
  recordTime: string;
  finalizationTime: string;
  result: "accepted" | "rejected";
  submittingParticipant: string;
  submittingParties: string[];
  mediatorGroup: number;
  // Empty for a request that is not a transaction.
  views: VerdictView[];
  rootViews: number[];
}
