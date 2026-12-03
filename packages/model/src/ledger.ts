// The ledger and topology as Sandtable shows them (PLAN.md sections 8 and 14). Our own types,
// independent of the Ledger API's wire format, which only packages/canton-client speaks.

export interface Party {
  id: string;
  // The unit hosting it, when it is one of ours.
  unit: string | null;
  alias: string | null;
  local: boolean;
  inSpec: boolean;
}

export type LedgerRight =
  | { kind: "actAs"; party: string }
  | { kind: "readAs"; party: string }
  | { kind: "executeAs"; party: string }
  | { kind: "actAsAnyParty" }
  | { kind: "readAsAnyParty" }
  | { kind: "executeAsAnyParty" }
  | { kind: "participantAdmin" }
  | { kind: "identityProviderAdmin" };

export interface LedgerUser {
  id: string;
  unit: string;
  primaryParty: string | null;
  rights: LedgerRight[];
  inSpec: boolean;
}

export interface PackageRef {
  packageId: string;
  name: string | null;
  version: string | null;
}

// One participant's vetting on one synchronizer. Any participant reports every participant's
// vetting, departed ones included (spike, F19).
export interface VettingEntry {
  participantId: string;
  // The unit it belongs to, or null for a departed or foreign participant.
  unit: string | null;
  synchronizerId: string;
  packages: PackageRef[];
}

export type UpdateKind = "transaction" | "reassignment" | "topology";

// What a collector keeps for every update: enough to navigate. Bodies are fetched on demand.
export interface UpdateHeader {
  unit: string;
  // Local to the participant.
  offset: number;
  // The same on every participant that sees the update: the key across participants (spike, F19).
  updateId: string;
  kind: UpdateKind;
  synchronizerId: string;
  recordTime: string;
  commandId: string | null;
  workflowId: string | null;
  templates: string[];
  witnesses: string[];
  // Bytes paid for the confirmation request, set on the submitting participant.
  paidTrafficCost: number | null;
}

// An event id is `<updateId>:<nodeId>`. The Ledger API has no event ids of its own, and node ids
// are those of one participant's view, so an event id is stable only within that view.
export type LedgerEvent =
  | {
      kind: "created";
      eventId: string;
      contractId: string;
      templateId: string;
      witnesses: string[];
      signatories: string[];
      observers: string[];
      payload: unknown;
    }
  | { kind: "archived"; eventId: string; contractId: string; templateId: string; witnesses: string[] }
  | {
      kind: "exercised";
      eventId: string;
      contractId: string;
      // The template that defines the choice, as the node reports it: the contract's template.
      templateId: string;
      // The interface the choice was exercised through, when it belongs to one, such as the token
      // standard's TransferFactory; null for a choice of the template itself. Milestone W matches
      // a step named by interface with it.
      interfaceId: string | null;
      choice: string;
      consuming: boolean;
      actingParties: string[];
      witnesses: string[];
      argument: unknown;
      result: unknown;
      // Events this one caused, for the transaction tree.
      children: string[];
    };

export interface LedgerUpdate {
  header: UpdateHeader;
  events: LedgerEvent[];
}

export interface ActiveContract {
  contractId: string;
  templateId: string;
  synchronizerId: string;
  signatories: string[];
  observers: string[];
  payload: unknown;
  createdAtOffset: number | null;
}

// What to read: a participant-wide reader sees every party, which needs a user with CanReadAsAnyParty.
// `parties` is never empty: an empty list would read as every party, so implementations refuse it.
export type UpdateFilter = { kind: "any-party" } | { kind: "parties"; parties: string[] };

// Converting a record time to a participant's offset (spike, F19). "not-observed-yet" is usually a
// lag of under a minute. A time before the participant joined is not detected this way: it returns
// offset 1.
export type RecordTimeLookup = { kind: "offset"; offset: number } | { kind: "not-observed-yet" } | { kind: "not-found" };

// Collectors (PLAN.md section 8.1).
export const COLLECTOR_STATES = ["idle", "connecting", "catching-up", "live", "lagging", "paused", "offline", "unauthorized", "pruned-gap", "error"] as const;
export type CollectorState = (typeof COLLECTOR_STATES)[number];

export interface CollectorStatus {
  unit: string;
  source: "updates" | "topology" | "traffic";
  state: CollectorState;
  lastOffset: number | null;
  // The first offset the index still holds. Older history is read from the node.
  coverageStartOffset: number | null;
  // Final record time observed per synchronizer, from /v2/state/ledger-end.
  recordTimes: Record<string, string>;
  error: string | null;
}

// One cell of the privacy view: one update, one participant (PLAN.md section 8.3). "no-events" is
// stated only on positive evidence. It means no ledger events for parties hosted there, not that
// nothing of the transaction reached the participant: a fetch-only informee has no event.
export type VisibilityCell =
  { kind: "sees"; parties: string[]; events: number } | { kind: "no-events" } | { kind: "not-linked-then" } | { kind: "unknown"; reason: string };

// A command, in our terms. Arguments are Daml values in the JSON Ledger API's encoding.
export type LedgerCommand =
  { kind: "create"; templateId: string; arguments: unknown } | { kind: "exercise"; templateId: string; contractId: string; choice: string; argument: unknown };

export interface Submission {
  actAs: string[];
  readAs: string[];
  // Deterministic per operation step, so a resumed step cannot submit twice.
  commandId: string;
  commands: LedgerCommand[];
  synchronizerId: string | null;
}
