// Routes of the ledger feature, under /api/ledger (PLAN.md sections 10.6 and 14).
//
// Reads that take filters are POST routes with a JSON body and "read" access. `RouteDef` carries the
// types of path parameters, body, and response, but not of a query string. A body keeps one
// declaration typed for the web client, the server handler, and the CLI. Bodies accept numbers
// written as strings, because the CLI passes arguments as text.
//
// A party in a body is a party id or an alias from the spec's seed, such as "alice". An alias is
// resolved on the unit the request names, and the response states the party id it resolved to.

import { z } from "zod";
import {
  route,
  type ActiveContract,
  type CollectorStatus,
  type DamlChoice,
  type DamlDataType,
  type DamlField,
  type DamlPartyFields,
  type DamlType,
  type LedgerEvent,
  type LedgerUpdate,
  type NoParams,
  type Party,
  type UnitSnapshot,
  type UpdateHeader,
  type UpdateKind,
  type VisibilityCell,
} from "@sandtable/model";
import type { LedgerHeader } from "./roots.ts";
import type { ResolvedTemplateRef } from "./templates.ts";

export const MAX_UPDATE_PAGE = 500;
export const DEFAULT_UPDATE_PAGE = 50;
export const MAX_CONTRACT_PAGE = 500;
export const DEFAULT_CONTRACT_PAGE = 100;

// An absent or null body means "no filters", so a CLI call without options is valid.
const orEmpty = (value: unknown): unknown => value ?? {};
const party = z.string().trim().min(1);

const template = z.string().trim().min(1).max(512);
// true or false, also as text from the CLI.
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")]);

export const UpdatePageRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // Only updates with an offset below this. Absent for the newest page.
    before: z.coerce.number().int().positive().optional(),
    // Only updates with an offset above this one, such as the ledger end before an action.
    after: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(MAX_UPDATE_PAGE).optional(),
    // Only updates this party witnessed. A party id or an alias.
    party: party.optional(),
    // Leave out network automation (automation.ts), as this unit's node shows each update.
    hideAutomation: flag.optional(),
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
    // Only contracts of this template: "Module:Template", "#package-name:Module:Template", or a
    // full template id.
    template: template.optional(),
    pageSize: z.coerce.number().int().min(1).max(MAX_CONTRACT_PAGE).optional(),
    pageToken: z.string().min(1).optional(),
  }),
);
export type ActiveContractsRequest = z.output<typeof ActiveContractsRequestSchema>;

export const ContractRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // The contract as this party sees it. Absent: as the whole validator sees it.
    party: party.optional(),
    // The contract's template, when the caller knows it, so the search reads only updates that
    // touch it. Without it, the active contracts are read first to find it.
    template: template.optional(),
  }),
);
export type ContractRequest = z.output<typeof ContractRequestSchema>;

export const LineageRequestSchema = z.preprocess(orEmpty, z.strictObject({ party: party.optional() }));
export type LineageRequest = z.output<typeof LineageRequestSchema>;

export const MAX_LIVE = 200;
export const DEFAULT_LIVE = 50;

export const LiveRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    unit: z.string().trim().min(1).optional(),
    party: party.optional(),
    template: template.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIVE).optional(),
    // The app filter (PLAN.md v6, phase A8): an app id, or several separated by commas.
    app: z.string().trim().min(1).optional(),
    // Leave out network automation (automation.ts): updates that are automation on every unit that
    // holds them.
    hideAutomation: flag.optional(),
    // Only the updates of one workflow (milestone W, phase W2), as <app>/<workflow id>, and of one of
    // its steps.
    workflow: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/, { error: "a workflow is <app>/<workflow id>, such as registry/transfer" })
      .optional(),
    step: z.string().trim().min(1).optional(),
  }),
);
export type LiveRequest = z.output<typeof LiveRequestSchema>;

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
  // The party id, when the request named a party by id or by alias.
  party: string | null;
  // The `before` the page was read with. Null for the newest page.
  before: number | null;
  // The `after` the page was read with: only offsets above it. Null for no lower bound.
  after: number | null;
  // Newest first.
  headers: LedgerHeader[];
  // "index": Sandtable's index. "node": read from the node, for history older than the index holds.
  source: "index" | "node";
  // Pass as `before` for the next older page. Null when the node has nothing older to give.
  nextBefore: number | null;
  // The node pruned every offset at or below this one, so nothing older can be read. Null when
  // nothing is pruned, or not known for this page.
  prunedUpTo: number | null;
  // With `hideAutomation`: how many updates of network automation this page left out, between the
  // offsets it covers. Null when the request did not hide them.
  hiddenAutomation: number | null;
  collector: LedgerCollectorStatus;
}

// What one unit's node answered for one update id. "not-found" is the node's answer for that view
// at the time it was asked. "unknown" is anything else, with the reason: a failed read is never absent.
// A step of a workflow an update was matched to (milestone W, phase W2), on one participant's view.
// `unplaced`: the update fits several steps that conditions and lineage could not tell apart, and is
// listed under each.
export interface WorkflowLabel {
  app: string;
  workflow: string;
  title: string;
  step: string;
  stepTitle: string;
  leg: string | null;
  legTitle: string | null;
  how: "action" | "condition" | "lineage";
  unplaced: boolean;
}

// A workflow the Live filter offers, with its steps.
export interface WorkflowOption {
  app: string;
  workflow: string;
  title: string;
  steps: { id: string; title: string }[];
}

// How far matching has read a unit's updates, and where it stopped when a read failed: updates after
// it are not matched yet, which is not the same as matching nothing.
export interface WorkflowCoverage {
  unit: string;
  through: number | null;
  stopped: { offset: number; reason: string } | null;
}

export type UnitUpdateResult =
  { unit: string; outcome: "found"; update: LedgerUpdate } | { unit: string; outcome: "not-found" } | { unit: string; outcome: "unknown"; reason: string };

export interface UpdateLookup {
  updateId: string;
  party: string | null;
  results: UnitUpdateResult[];
  // The workflow steps the update matched, by unit, when the network has workflow specs; and why a
  // unit's match is not known, such as a read that stopped before it.
  workflows?: { labels: Record<string, WorkflowLabel[]>; unknown: Record<string, string> } | undefined;
}

export interface ActiveContractsPage {
  unit: string;
  // The offset the contracts are active at. Ask for the next page at this same offset.
  atOffset: number;
  party: string | null;
  // The template filter as given. With one, the node's pages are read and filtered here until the
  // page is full or the node has no more, so a page may hold fewer than its size.
  template: string | null;
  contracts: ActiveContract[];
  // How many contracts were read from the node for this page, filtered or not.
  read: number;
  nextPageToken: string | null;
}

// ---------------------------------------------------------------------------------------------
// The types of a template's fields, read from a DAR Sandtable can read: one the spec's seed names.

export interface TemplateTypes {
  status: "read";
  templateId: string;
  package: { packageId: string; name: string | null; version: string | null };
  // The DAR file it was read from, relative to the spec.
  source: string;
  module: string;
  name: string;
  // The template's record fields, in order. Null when the package has no such record.
  fields: DamlField[] | null;
  signatories: DamlPartyFields;
  observers: DamlPartyFields;
  key: DamlType | null;
  choices: DamlChoice[];
  // Every data type the fields and choices reach, by "<package id>:<module>:<name>".
  dataTypes: Record<string, DamlDataType>;
}

export type TemplateTypesResponse =
  | TemplateTypes
  // No DAR Sandtable can read holds the package. Its contracts are shown as the node returns them.
  | { status: "no-dar"; templateId: string; reason: string }
  // The DARs, or the Daml-LF protos to read them with, could not be read now.
  | { status: "unknown"; templateId: string; reason: string };

// ---------------------------------------------------------------------------------------------
// A contract's lifecycle, as one unit's node returns it, and the lineage of a transaction.

// One event on a contract, with the transaction it is in, as one unit's node returned it.
export interface ContractEvent {
  unit: string;
  updateId: string;
  // On that unit's participant.
  offset: number;
  recordTime: string;
  event: LedgerEvent;
}

// What a search of one unit's history covered, so a reader knows where an answer ends.
export interface SearchCoverage {
  // Updates read from the node.
  read: number;
  // The template the search narrowed to: only updates that touch a template of that name were read.
  // Null when every update in the range was read.
  template: string | null;
  // The offsets the index covered and the search went through, on that unit. Null when the unit
  // has no index.
  range: { from: number; to: number } | null;
  // The search read every update the index pointed it to, and the index held this unit's history
  // over the whole range searched.
  complete: boolean;
  // Why it is not complete, in words. Empty when it is.
  gaps: string[];
}

export type ContractState =
  // Read from the node's active contracts at that offset.
  | { kind: "active"; atOffset: number }
  // A consuming exercise or an archived event was found.
  | { kind: "archived" }
  // The search covered every update the unit's node has, as far as Sandtable has read, and none has
  // an event on the contract: this unit's parties are neither stakeholders nor witnesses of it.
  // `template`: the search read only updates that touch it.
  | { kind: "not-here"; upTo: number; template: string | null }
  // This unit hosts no stakeholder of the contract: it saw the contract created, as a witness, and
  // does not see what happens to it next.
  | { kind: "not-a-stakeholder"; witnesses: string[] }
  | { kind: "unknown"; reason: string };

export interface ContractLifecycle {
  unit: string;
  contractId: string;
  party: string | null;
  templateId: string | null;
  // The created event, with its arguments, signatories, and observers. Null when not found: the
  // coverage says how far the search went.
  created: ContractEvent | null;
  // Every exercise and archive on the contract, in offset order. The consuming one is `archived`.
  uses: ContractEvent[];
  archived: ContractEvent | null;
  state: ContractState;
  coverage: SearchCoverage;
}

// A contract the transaction used or created, and where else it appears.
export interface LineageContract {
  contractId: string;
  templateId: string;
  // "input": exercised or archived here, created earlier. "output": created here.
  role: "input" | "output";
  // For an input: the event that created it. For an output: the events that used it later. Each
  // from the unit it was found on, this one first.
  events: ContractEvent[];
  // Units searched beyond this one, because this unit's view ended.
  searchedElsewhere: string[];
  // Where the view ends, in words: what this unit cannot see and why, or what was not searched.
  ends: string[];
}

export interface LineageStep {
  updateId: string;
  recordTime: string;
  // The units it was found on, with the offset there.
  seenOn: { unit: string; offset: number }[];
  // "before": created a contract this transaction used. "after": used a contract it created.
  relation: "before" | "after";
  // The events on the contracts of the lineage in that transaction.
  events: { contractId: string; templateId: string; kind: LedgerEvent["kind"]; choice: string | null; consuming: boolean }[];
}

export interface Lineage {
  unit: string;
  updateId: string;
  party: string | null;
  // The transaction itself, as this unit's node returns it.
  update: LedgerUpdate;
  contracts: LineageContract[];
  before: LineageStep[];
  after: LineageStep[];
}

// ---------------------------------------------------------------------------------------------
// The live view: new updates across units.

export interface LiveSnapshot {
  // Newest first by record time: the newest `limit` that match, from every unit's index.
  headers: LedgerHeader[];
  // The filters as applied. A party alias is resolved; a template by package name is resolved to
  // the package ids the units list, so the web can apply the same filter to what arrives.
  filter: {
    unit: string | null;
    party: string | null;
    template: ResolvedTemplateRef | null;
    workflow: { app: string; workflow: string; step: string | null } | null;
  };
  collectors: LedgerCollectorStatus[];
  // The apps each update belongs to, by update id (model apps.ts): those whose validators hold it, among
  // the headers listed, and those whose parties witnessed it. Two or more: it is between them. Only
  // updates of some app are listed; empty for a network of no app.
  apps: Record<string, string[]>;
  // With `hideAutomation`: the network parties the updates were judged by (automation.ts), so the
  // web can judge what arrives later the same way, and how many updates newer than the oldest one
  // listed were left out. Null when the request did not hide them.
  automation: { networkParties: string[]; hidden: number } | null;
  // When the network has workflow specs: what the filter offers, each listed update's steps by update
  // id, how far each unit's updates are matched, and how many problems the specs have. Null without
  // workflow specs.
  workflows: { options: WorkflowOption[]; labels: Record<string, WorkflowLabel[]>; coverage: WorkflowCoverage[]; problems: number } | null;
}

// Event data on LEDGER_TOPICS.updates: updates a live collector stored, newest last. `dropped` is
// how many more it stored in the same batch that are not in the event.
export interface LiveBatch {
  unit: string;
  instanceId: string;
  headers: LedgerHeader[];
  dropped: number;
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
  // The types of a template's fields and choices, from a DAR the spec's seed names. The template id
  // is the one the Ledger API reports, "<package id>:<module>:<entity>".
  templateTypes: route<{ templateId: string }, undefined, TemplateTypesResponse>("GET", "/api/ledger/templates/:templateId/types"),
  // One contract's lifecycle on a unit: its created event, every exercise and archive, and whether
  // it is active, each read from the node.
  contract: route<{ unit: string; contractId: string }, ContractRequest, ContractLifecycle>("POST", "/api/ledger/units/:unit/contracts/:contractId", "read"),
  // The transactions around one: those that created the contracts it used, and those that later
  // used the contracts it created.
  lineage: route<{ unit: string; updateId: string }, LineageRequest, Lineage>("POST", "/api/ledger/units/:unit/updates/:updateId/lineage", "read"),
  // The newest updates across units, filtered, for the live view. New ones arrive on the
  // ledger/updates topic.
  live: route<NoParams, LiveRequest, LiveSnapshot>("POST", "/api/ledger/live", "read"),
} as const;

// Event topics.
//   collectors  Data: LedgerCollectorStatus[], the same list GET /api/ledger/collectors returns,
//               sent when a collector changes state or stores headers.
//   updates     Data: LiveBatch, the updates a collector stored while live, as they arrive.
export const LEDGER_TOPICS = {
  collectors: "ledger/collectors",
  updates: "ledger/updates",
} as const;
