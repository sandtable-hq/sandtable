// What the traffic routes answer (PLAN.md section 17, "Exact, on this network"). Everything here is
// read from the SV's synchronizer nodes or worked out from what they report; a read that fails says
// so with its reason, and is never shown as zero.

import type { MemberTraffic, TrafficParameters, TrafficSnapshot } from "@sandtable/model";
import type { PricedBytes } from "./pricing.ts";

// A public network's dated snapshot of traffic fees and prices, stacks/networks/<network>.json.
export interface PricesView {
  network: string;
  // Null when there is none, or it cannot be read (see `unknown`).
  snapshot: TrafficSnapshot | null;
  // Where the snapshot comes from: the one that comes with Sandtable, or the person's refresh in
  // Sandtable's home, whichever is newer. Null with no snapshot.
  origin: "bundled" | "refreshed" | null;
  ageDays: number | null;
  // Older than STALE_AFTER_DAYS.
  stale: boolean;
  unknown: string | null;
  // A refresh that is there but cannot be read, said even when the bundled snapshot stands in for it.
  note: string | null;
}

// The synchronizer's traffic parameters, from the SV's sequencer's topology.
export interface TrafficParametersView {
  // As the sequencer's store names it: the physical id, which names the protocol version.
  synchronizerId: string | null;
  protocolVersion: number | null;
  // Null when the synchronizer has no traffic control, or the read failed (see `unknown`).
  parameters: TrafficParameters | null;
  // When they took effect.
  validFrom: string | null;
  readAt: string;
  // Why they could not be read. Null when they were.
  unknown: string | null;
}

// One envelope of a transaction's confirmation request, as the sequencer charged it.
export interface EnvelopeView {
  index: number;
  // What the sequencer charged for it, in bytes.
  cost: number;
  // The views it carries, by the mediator's numbering, with their informees. Empty for an envelope
  // without a view, such as the mediator's informee message.
  views: { id: number; informees: string[] }[];
  // View hashes on the envelope that the mediator's verdict does not name.
  unknownViewHashes: string[];
  // For an envelope with views: the participants that host the views' informees, which a view's
  // envelope goes to (spike F32), by unit where Sandtable knows it. Null for an envelope without a
  // view, or when a party's hosting could not be read.
  recipients: { participants: string[]; units: (string | null)[] } | null;
  // The size that gives the cost for those recipients, and the cost split into writing and reading.
  // Null when no recipients are known, or no size gives the cost.
  size: number | null;
  writeCost: number | null;
  readCost: number | null;
}

export interface TransactionTraffic {
  updateId: string;
  // The unit whose node returned the update.
  unit: string;
  recordTime: string;
  submittingParticipant: { participant: string; unit: string | null } | null;
  submittingParties: string[];
  // What the sequencer charged the submitting participant: the transaction's paid traffic cost.
  totalCost: number;
  envelopes: EnvelopeView[];
  parameters: TrafficParametersView;
  checks: {
    // The envelopes plus the base event cost make the total.
    addsUp: boolean;
    // Every view the mediator saw is on exactly one envelope. Null without the verdict.
    everyViewOnce: boolean | null;
    // Every view envelope has a size for its recipients. Null when none has known recipients.
    sizesFit: boolean | null;
  };
  // What could not be read, each with why, such as the mediator's verdict or a party's hosting.
  unknowns: string[];
  // The charge priced at MainNet's fees and prices, from its dated snapshot. Null without one.
  mainnet: { readAt: string; stale: boolean; priced: PricedBytes } | null;
}

export type MemberKind = "participant" | "mediator" | "sequencer" | "other";

export interface MemberView {
  member: string;
  kind: MemberKind;
  // The unit whose node it is, matched by its uid. Null for a member of no unit Sandtable knows.
  unit: string | null;
  // Splice gives the SV's participant and mediator unlimited extra traffic (spike F32).
  unlimited: boolean;
  traffic: MemberTraffic;
}

// One sample of a member's traffic, taken by the daemon.
export interface MemberPoint {
  at: string;
  baseTrafficRemainder: number;
  extraTrafficPurchased: number;
  extraTrafficConsumed: number;
}

// What a member spent between two of the daemon's samples, and how much of it its transactions
// explain. The free allowance refills at a fixed rate up to its cap, rounded down at each message
// (Canton's TrafficConsumed), so spending is known only while the allowance cannot have been full:
// when the first reading plus the refill since stays at or under the cap.
export interface MemberInterval {
  from: string;
  to: string;
  // Bytes spent: the free allowance used, its refill counted, plus bought traffic used. Exact to
  // within one byte per message the member sent. Null when the allowance may have been full, which
  // hides spending.
  spent: number | null;
  // The confirmation requests of the transactions it submitted in the interval, by the mediator's
  // verdicts, and what the sequencer charged for them.
  transactions: number;
  transactionBytes: number;
  // What its transactions do not explain: ACS commitments, topology changes, and its other messages.
  // Null when `spent` is, or when not every transaction could be read (`incomplete`).
  unattributed: number | null;
  // Why the transactions are not all counted, such as more verdicts than one read gives. Null when
  // they are.
  incomplete: string | null;
}

export interface MembersTraffic {
  // Read now, at the latest time the sequencer can state safely: the same time for every member.
  members: MemberView[];
  // The daemon's samples since it started, oldest first, per member, at most MAX_SAMPLES each.
  history: { member: string; points: MemberPoint[] }[];
  // Between each two samples, per participant, oldest first, as many as the samples.
  intervals: { member: string; intervals: MemberInterval[] }[];
  sampleEveryMs: number;
  readAt: string;
  // Why the members could not be read now. The history is still given.
  unknown: string | null;
}
