// Filters and updates: our UpdateFilter to the JSON Ledger API's formats, and its updates and
// events to our LedgerUpdate. Shapes follow the JSON Ledger API's OpenAPI document; the wrapping of
// page items as { update: { Transaction: { value } } } and of events as { CreatedEvent: { ... } } was
// seen live in the spike (F19).

import type { ActiveContract, LedgerEvent, LedgerUpdate, UpdateFilter, UpdateHeader, UpdateKind } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { integer, list, object, optionalInteger, optionalString, string, strings, unique, variant, type WireObject } from "../wire.ts";

const LEDGER_EFFECTS = "TRANSACTION_SHAPE_LEDGER_EFFECTS";

// Every template, without created-event blobs.
const WILDCARD = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };

// EventFormat. A participant-wide reader uses filtersForAnyParty, which needs CanReadAsAnyParty.
export function eventFormat(filter: UpdateFilter): Record<string, unknown> {
  if (filter.kind === "any-party") return { filtersForAnyParty: WILDCARD, verbose: false };
  if (filter.parties.length === 0) throw new TypeError("a party filter needs at least one party");
  return { filtersByParty: Object.fromEntries(filter.parties.map((party) => [party, WILDCARD])), verbose: false };
}

// TransactionFormat in the ledger-effects shape, which carries exercised events and so the
// transaction tree.
export function transactionFormat(filter: UpdateFilter): Record<string, unknown> {
  return { eventFormat: eventFormat(filter), transactionShape: LEDGER_EFFECTS };
}

// UpdateFormat for transactions, reassignments, and party-to-participant topology events.
export function updateFormat(filter: UpdateFilter): Record<string, unknown> {
  return {
    includeTransactions: transactionFormat(filter),
    includeReassignments: eventFormat(filter),
    includeTopologyEvents: { includeParticipantAuthorizationEvents: { parties: filter.kind === "any-party" ? [] : filter.parties } },
  };
}

// An Update: { Transaction | Reassignment | TopologyTransaction | OffsetCheckpoint: { value } }.
// Null for an offset checkpoint, which is not an update.
export function updateFrom(unit: string, wire: unknown, where: string): LedgerUpdate | null {
  const [kind, inner] = variant(wire, where);
  const value = object(object(inner, where).value, where);
  switch (kind) {
    case "Transaction":
      return transactionFrom(unit, value, where);
    case "Reassignment":
      return reassignmentFrom(unit, value, where);
    case "TopologyTransaction":
      return topologyFrom(unit, value, where);
    case "OffsetCheckpoint":
      return null;
    default:
      throw protocolError(where, `unknown update kind "${kind}"`);
  }
}

// A JsTransaction.
export function transactionFrom(unit: string, tx: WireObject, where: string): LedgerUpdate {
  const updateId = string(tx, "updateId", where);
  const positioned = list(tx, "events", where).map((event) => eventFrom(updateId, event, where));
  linkChildren(positioned);
  const events = positioned.map((entry) => entry.event);
  return { header: headerOf(unit, "transaction", tx, events, where), events };
}

// A JsReassignment. An assignment is shown as the contract's created event on the target
// synchronizer, an unassignment as its archived event on the source. Reassignment details arrive
// with M4.
function reassignmentFrom(unit: string, value: WireObject, where: string): LedgerUpdate {
  const updateId = string(value, "updateId", where);
  const events = list(value, "events", where).map((wire): LedgerEvent => {
    const [kind, inner] = variant(wire, where);
    if (kind === "JsAssignmentEvent") return createdFrom(updateId, object(object(inner, where).createdEvent, where), where).event;
    if (kind === "JsUnassignedEvent") {
      const unassigned = object(object(inner, where).value, where);
      return {
        kind: "archived",
        eventId: eventIdOf(updateId, unassigned, where),
        contractId: string(unassigned, "contractId", where),
        templateId: string(unassigned, "templateId", where),
        witnesses: strings(unassigned, "witnessParties", where),
      };
    }
    throw protocolError(where, `unknown reassignment event "${kind}"`);
  });
  return { header: headerOf(unit, "reassignment", value, events, where), events };
}

// A JsTopologyTransaction. It has no ledger events. Its witnesses are the parties whose hosting
// changed.
function topologyFrom(unit: string, value: WireObject, where: string): LedgerUpdate {
  const parties = list(value, "events", where).flatMap((wire) => {
    const event = object(wire, where).event;
    if (event === undefined) return [];
    const [kind, inner] = variant(event, where);
    if (kind === "Empty") return [];
    return [string(object(object(inner, where).value, where), "partyId", where)];
  });
  const header = headerOf(unit, "topology", value, [], where);
  return { header: { ...header, witnesses: unique(parties) }, events: [] };
}

function headerOf(unit: string, kind: UpdateKind, value: WireObject, events: LedgerEvent[], where: string): UpdateHeader {
  return {
    unit,
    offset: integer(value, "offset", where),
    updateId: string(value, "updateId", where),
    kind,
    synchronizerId: string(value, "synchronizerId", where),
    recordTime: string(value, "recordTime", where),
    commandId: optionalString(value, "commandId", where),
    workflowId: optionalString(value, "workflowId", where),
    templates: unique(events.map((event) => event.templateId)),
    witnesses: unique(events.flatMap((event) => event.witnesses)),
    paidTrafficCost: optionalInteger(value, "paidTrafficCost", where),
  };
}

interface Positioned {
  event: LedgerEvent;
  nodeId: number;
  // For an exercised event, the last node id among its descendants.
  lastDescendant: number | null;
}

// An Event: { CreatedEvent | ArchivedEvent | ExercisedEvent: { ... } }.
function eventFrom(updateId: string, wire: unknown, where: string): Positioned {
  const [kind, inner] = variant(wire, where);
  const event = object(inner, where);
  switch (kind) {
    case "CreatedEvent":
      return createdFrom(updateId, event, where);
    case "ArchivedEvent":
      return {
        event: {
          kind: "archived",
          eventId: eventIdOf(updateId, event, where),
          contractId: string(event, "contractId", where),
          templateId: string(event, "templateId", where),
          witnesses: strings(event, "witnessParties", where),
        },
        nodeId: integer(event, "nodeId", where),
        lastDescendant: null,
      };
    case "ExercisedEvent":
      return {
        event: {
          kind: "exercised",
          eventId: eventIdOf(updateId, event, where),
          contractId: string(event, "contractId", where),
          templateId: string(event, "templateId", where),
          interfaceId: optionalString(event, "interfaceId", where),
          choice: string(event, "choice", where),
          consuming: event.consuming === true,
          actingParties: strings(event, "actingParties", where),
          witnesses: strings(event, "witnessParties", where),
          argument: event.choiceArgument ?? null,
          result: event.exerciseResult ?? null,
          children: [],
        },
        nodeId: integer(event, "nodeId", where),
        lastDescendant: integer(event, "lastDescendantNodeId", where),
      };
    default:
      throw protocolError(where, `unknown event kind "${kind}"`);
  }
}

function createdFrom(updateId: string, event: WireObject, where: string): Positioned {
  return {
    event: {
      kind: "created",
      eventId: eventIdOf(updateId, event, where),
      contractId: string(event, "contractId", where),
      templateId: string(event, "templateId", where),
      witnesses: strings(event, "witnessParties", where),
      signatories: strings(event, "signatories", where),
      observers: strings(event, "observers", where),
      payload: event.createArgument ?? null,
    },
    nodeId: integer(event, "nodeId", where),
    lastDescendant: null,
  };
}

// The Ledger API has no event ids. Node ids are unique within one participant's view of an update,
// so "<updateId>:<nodeId>" names an event there. Other participants may number the same node
// differently.
function eventIdOf(updateId: string, event: WireObject, where: string): string {
  return `${updateId}:${integer(event, "nodeId", where)}`;
}

// An exercised event's descendants are the events whose node id is in (nodeId, lastDescendantNodeId].
// Its children are the descendants no other visible exercised event in between encloses. A filtered
// view may hide nodes; an event then becomes a child of its nearest visible ancestor.
function linkChildren(events: Positioned[]): void {
  const open: Positioned[] = [];
  for (const entry of [...events].sort((a, b) => a.nodeId - b.nodeId)) {
    while (open.length > 0 && (open[open.length - 1]?.lastDescendant ?? -1) < entry.nodeId) open.pop();
    const parent = open[open.length - 1]?.event;
    if (parent?.kind === "exercised") parent.children.push(entry.event.eventId);
    if (entry.event.kind === "exercised" && entry.lastDescendant !== null && entry.lastDescendant > entry.nodeId) open.push(entry);
  }
}

// One entry of an active-contracts page: { workflowId, contractEntry: { JsActiveContract | ... } }.
// Null for entries that are not active contracts: JsEmpty, and incomplete reassignments, which
// are not asked for.
export function activeContractFrom(wire: unknown, where: string): ActiveContract | null {
  const entry = object(wire, where).contractEntry;
  if (entry === undefined) return null;
  const [kind, inner] = variant(entry, where);
  if (kind !== "JsActiveContract") return null;
  const active = object(inner, where);
  const created = object(active.createdEvent, where);
  return {
    contractId: string(created, "contractId", where),
    templateId: string(created, "templateId", where),
    synchronizerId: string(active, "synchronizerId", where),
    signatories: strings(created, "signatories", where),
    observers: strings(created, "observers", where),
    payload: created.createArgument ?? null,
    createdAtOffset: optionalInteger(created, "offset", where),
  };
}
