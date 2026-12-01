// Routes of the ledger feature, under /api/ledger (PLAN.md sections 10.6 and 14).
//
// Reads that take filters are POST routes with a JSON body. `RouteDef` carries the types of path
// parameters, body, and response, but not of a query string, and the web shell's client sends no
// query string. A body keeps one declaration typed for the web client, the server handler, and
// the CLI. Bodies accept numbers written as strings, because the CLI passes arguments as text.

import { z } from "zod";
import {
  route,
  type ActiveContract,
  type CollectorStatus,
  type LedgerEvent,
  type LedgerUpdate,
  type NoParams,
  type Party,
  type UnitSnapshot,
  type UpdateHeader,
  type UpdateKind,
  type VisibilityCell,
} from "@sandtable/model";

export const MAX_UPDATE_PAGE = 500;
export const DEFAULT_UPDATE_PAGE = 50;
export const MAX_CONTRACT_PAGE = 500;
export const DEFAULT_CONTRACT_PAGE = 100;

// An absent or null body means "no filters", so a CLI call without options is valid.
const orEmpty = (value: unknown): unknown => value ?? {};
const party = z.string().trim().min(1);

export const UpdatePageRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // Only updates with an offset below this. Absent for the newest page.
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(MAX_UPDATE_PAGE).optional(),
    // Only updates this party witnessed.
    party: party.optional(),
  }),
);
export type UpdatePageRequest = z.output<typeof UpdatePageRequestSchema>;

export const UpdateLookupRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // Ask only this unit. Absent: ask every participant unit.
    unit: z.string().trim().min(1).optional(),
    // The view of this party, fetched from the node with the party's filter. Absent: the whole validator.
    party: party.optional(),
  }),
);
export type UpdateLookupRequest = z.output<typeof UpdateLookupRequestSchema>;

export const ActiveContractsRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // The offset to read at. Absent: the ledger end when the request arrives, stated in the response.
    offset: z.coerce.number().int().nonnegative().optional(),
    party: party.optional(),
    pageSize: z.coerce.number().int().min(1).max(MAX_CONTRACT_PAGE).optional(),
    pageToken: z.string().min(1).optional(),
  }),
);
export type ActiveContractsRequest = z.output<typeof ActiveContractsRequestSchema>;

// A collector's status, with what the ledger views need besides the model's fields.
export interface LedgerCollectorStatus extends CollectorStatus {
  source: "updates";
  // The unit instance it reads. Null for a unit that was never created.
  instanceId: string | null;
  // The unit instance was removed. Its headers are kept, within the index's cap.
  departed: boolean;
  headerCount: number;
  // The node's ledger end when the collector last caught up.
  ledgerEndOffset: number | null;
  // Offsets the node pruned before the collector read them. The index starts after them.
  prunedGap: { fromOffset: number; toOffset: number } | null;
  // Why the state is what it is, in words, such as how far behind a lagging node is.
  detail: string | null;
  // When the collector last changed state or stored headers.
  updatedAt: string | null;
}

export interface UpdatePage {
  unit: string;
  instanceId: string | null;
  departed: boolean;
  party: string | null;
  // The `before` the page was read with. Null for the newest page.
  before: number | null;
  // Newest first.
  headers: UpdateHeader[];
  // "index": Sandtable's index. "node": read from the node, for history older than the index holds.
  source: "index" | "node";
  // Pass as `before` for the next older page. Null when the node has nothing older to give.
  nextBefore: number | null;
  // The node pruned every offset at or below this one, so nothing older can be read. Null when
  // nothing is pruned, or not known for this page.
  prunedUpTo: number | null;
  collector: LedgerCollectorStatus;
}

// What one unit's node answered for one update id. "not-found" is the node's answer for that view
// at the time it was asked. "unknown" is anything else, with the reason: a failed read is never absent.
export type UnitUpdateResult =
  { unit: string; outcome: "found"; update: LedgerUpdate } | { unit: string; outcome: "not-found" } | { unit: string; outcome: "unknown"; reason: string };

export interface UpdateLookup {
  updateId: string;
  party: string | null;
  results: UnitUpdateResult[];
}

export interface ActiveContractsPage {
  unit: string;
  // The offset the contracts are active at. Ask for the next page at this same offset.
  atOffset: number;
  party: string | null;
  contracts: ActiveContract[];
  nextPageToken: string | null;
}

// ---------------------------------------------------------------------------------------------
// The privacy view (PLAN.md section 8.3): one transaction, every participant unit, one cell each.

// One event a participant's node returned, as the privacy view lists it.
export interface PrivacyEvent {
  eventId: string;
  kind: LedgerEvent["kind"];
  templateId: string;
  contractId: string;
  // The choice, for an exercised event. Null otherwise.
  choice: string | null;
  // The parties hosted on that participant that witnessed the event.
  witnesses: string[];
}

// One cell: what one participant unit's node holds of the transaction, when it was asked.
export interface PrivacyCellReport {
  unit: string;
  kind: UnitSnapshot["kind"];
  instanceId: string | null;
  cell: VisibilityCell;
  // For "sees": the events the node returned. Empty for every other cell.
  events: PrivacyEvent[];
  // For "sees": the transaction's offset on that participant. Offsets are local to a participant.
  offset: number | null;
  // What the node answered to each question it was asked, in words, so a reader can check the cell.
  evidence: string[];
}

// What the transaction is. The record time is the same on every participant that sees it (spike, F19).
export interface PrivacyTransaction {
  kind: UpdateKind;
  synchronizerId: string;
  recordTime: string;
  // Where these facts came from: the node of a unit that returned the update, or Sandtable's
  // index when no node that was asked returned it.
  source: { from: "node" | "index"; unit: string };
}

export interface PrivacyRow {
  updateId: string;
  // Null when no node returned the update and the index does not hold it.
  transaction: PrivacyTransaction | null;
  // One per participant unit of the network, in the network's order.
  cells: PrivacyCellReport[];
  // When the nodes were asked.
  askedAt: string;
}

export const ledgerRoutes = {
  collectors: route<NoParams, undefined, LedgerCollectorStatus[]>("GET", "/api/ledger/collectors"),
  updates: route<{ unit: string }, UpdatePageRequest, UpdatePage>("POST", "/api/ledger/units/:unit/updates/page", "read"),
  lookup: route<{ updateId: string }, UpdateLookupRequest, UpdateLookup>("POST", "/api/ledger/updates/:updateId/lookup", "read"),
  activeContracts: route<{ unit: string }, ActiveContractsRequest, ActiveContractsPage>("POST", "/api/ledger/units/:unit/active-contracts/page", "read"),
  parties: route<{ unit: string }, undefined, Party[]>("GET", "/api/ledger/units/:unit/parties"),
  // Asks every participant unit's node about the update id and decides one cell per unit.
  privacy: route<{ updateId: string }, undefined, PrivacyRow>("GET", "/api/ledger/privacy/updates/:updateId"),
} as const;

// Event topic. Data: LedgerCollectorStatus[], the same list GET /api/ledger/collectors returns,
// sent when a collector changes state or stores headers.
export const LEDGER_TOPICS = {
  collectors: "ledger/collectors",
} as const;
