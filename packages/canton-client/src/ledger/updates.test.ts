import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEvent } from "@sandtable/model";
import { accessWith, bodyOf, fixture, replay, sentBody } from "../test-support.ts";

const reader = { userId: "st-reader" };
const anyParty = { kind: "any-party" } as const;

interface WireEvent {
  contractId: string;
  templateId: string;
  witnessParties: string[];
  signatories?: string[];
  observers?: string[];
  createArgument?: unknown;
}
interface WireTx {
  updateId: string;
  offset: number;
  recordTime: string;
  synchronizerId: string;
  commandId: string;
  paidTrafficCost?: number;
  events: Record<string, WireEvent>[];
}
const pageItems = bodyOf<{ updates: { update: Record<string, { value: WireTx }> }[] }>("ledger/updates-page").updates;
const tap = pageItems[0]?.update.Transaction?.value as WireTx;
const offer = pageItems[1]?.update.Transaction?.value as WireTx;
const offerCreated = offer.events[1]?.CreatedEvent;

test("updatesPage() asks for transactions, reassignments, and topology events after an offset", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  const wildcard = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };
  assert.deepEqual(fake.seen[0]?.body, {
    beginOffsetExclusive: 323,
    maxPageSize: 200,
    updateFormat: {
      includeTransactions: { eventFormat: { filtersForAnyParty: wildcard, verbose: false }, transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" },
      includeReassignments: { filtersForAnyParty: wildcard, verbose: false },
      includeTopologyEvents: { includeParticipantAuthorizationEvents: { parties: [] } },
    },
  });
});

test("updatesPage() for named parties filters by party", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  await accessWith(fake.fetch)
    .ledger("bank-a", reader)
    .updatesPage({ afterOffset: 0, maxPageSize: 10, filter: { kind: "parties", parties: ["alice::1", "bob::2"] } });
  type Sent = { updateFormat: { includeTransactions: { eventFormat: { filtersByParty: Record<string, unknown> } }; includeTopologyEvents: unknown } };
  const format = sentBody<Sent>(fake).updateFormat;
  assert.deepEqual(Object.keys(format.includeTransactions.eventFormat.filtersByParty), ["alice::1", "bob::2"]);
  assert.deepEqual(format.includeTopologyEvents, { includeParticipantAuthorizationEvents: { parties: ["alice::1", "bob::2"] } });
});

test("updatesPage() rejects a party filter with no parties instead of reading everything", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  await assert.rejects(
    accessWith(fake.fetch)
      .ledger("bank-a", reader)
      .updatesPage({ afterOffset: 0, maxPageSize: 10, filter: { kind: "parties", parties: [] } }),
    TypeError,
  );
  assert.equal(fake.seen.length, 0);
});

test("updatesPage() decodes each kind of update, leaves out checkpoints, and returns the page's upper bound", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  const page = await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  assert.equal(page.highestOffset, 331);
  assert.deepEqual(
    page.updates.map((update) => [update.header.kind, update.header.offset]),
    [
      ["transaction", 324],
      ["transaction", 327],
      ["reassignment", 328],
      ["reassignment", 329],
      ["topology", 330],
    ],
  );
});

test("a transaction header carries what a collector indexes", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  const page = await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  const header = page.updates[1]?.header;
  assert.deepEqual(header, {
    unit: "bank-a",
    offset: offer.offset,
    updateId: offer.updateId,
    kind: "transaction",
    synchronizerId: offer.synchronizerId,
    recordTime: offer.recordTime,
    commandId: offer.commandId,
    // workflowId "" on the wire.
    workflowId: null,
    templates: [...new Set(offer.events.flatMap((event) => Object.values(event).map((inner) => inner.templateId)))],
    witnesses: [...new Set(offer.events.flatMap((event) => Object.values(event)[0]?.witnessParties ?? []))],
    paidTrafficCost: 5104,
  });
});

test("transaction events are decoded with their ids, payloads, and the tree", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  const page = await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  const [exercise, create] = page.updates[0]?.events ?? [];
  assert.equal(exercise?.kind, "exercised");
  assert.equal(create?.kind, "created");
  if (exercise?.kind !== "exercised" || create?.kind !== "created") return;
  assert.equal(exercise.eventId, `${tap.updateId}:0`);
  assert.equal(exercise.choice, "AmuletRules_DevNet_Tap");
  assert.equal(exercise.consuming, false);
  assert.deepEqual(exercise.children, [create.eventId]);
  assert.ok(exercise.actingParties[0]?.startsWith("st-banka-1::"));
  assert.deepEqual(exercise.result, { amuletSum: { amulet: create.contractId } });
  assert.equal(create.eventId, `${tap.updateId}:1`);
  assert.equal(create.contractId, tap.events[1]?.CreatedEvent?.contractId);
  assert.deepEqual(create.observers, []);
  assert.equal((create.payload as { owner: string }).owner, exercise.actingParties[0]);
});

test("a reassignment shows an assignment as created and an unassignment as archived", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  const page = await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  const [unassign, assign] = [page.updates[2], page.updates[3]];
  assert.deepEqual(
    unassign?.events.map((event) => event.kind),
    ["archived"],
  );
  assert.deepEqual(
    assign?.events.map((event) => event.kind),
    ["created"],
  );
  assert.equal(unassign?.events[0]?.contractId, assign?.events[0]?.contractId);
  assert.equal(assign?.header.commandId, null);
  assert.equal(assign?.header.paidTrafficCost, null);
});

test("a topology update has no events and names the parties whose hosting changed", async () => {
  const fake = replay(fixture("ledger/updates-page"));
  const page = await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 323, maxPageSize: 200, filter: anyParty });
  const topology = page.updates[4];
  assert.deepEqual(topology?.events, []);
  assert.equal(topology?.header.witnesses.length, 1);
  assert.ok(topology?.header.witnesses[0]?.startsWith("alice::"));
  assert.deepEqual(topology?.header.templates, []);
});

test("an empty page returns no updates and the bound to continue from", async () => {
  const fake = replay(fixture("ledger/updates-page-empty"));
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", reader).updatesPage({ afterOffset: 331, maxPageSize: 200, filter: anyParty }), {
    updates: [],
    highestOffset: 331,
  });
});

test("children follow lastDescendantNodeId: only direct children, nested exercises keep theirs", async () => {
  const fake = replay(fixture("ledger/update-tree"));
  const update = await accessWith(fake.fetch).ledger("bank-a", reader).updateById("x", anyParty);
  const byNode = (node: number): LedgerEvent | undefined => update?.events.find((event) => event.eventId.endsWith(`:${node}`));
  const children = (node: number): string[] => {
    const event = byNode(node);
    return event?.kind === "exercised" ? event.children.map((id) => id.split(":").pop() ?? "") : [];
  };
  assert.deepEqual(children(0), ["1", "3"]);
  assert.deepEqual(children(1), ["2"]);
  assert.deepEqual(children(3), ["4"]);
  // Node 5 is a second root: no parent lists it.
  assert.ok(!update?.events.some((event) => event.kind === "exercised" && event.children.some((id) => id.endsWith(":5"))));
  assert.equal(update?.header.workflowId, "wf-1");
});

test("updateById() sends the id and returns the update, with the unit in its header", async () => {
  const fake = replay(fixture("ledger/update-by-id"));
  const update = await accessWith(fake.fetch).ledger("bank-a", reader).updateById(offer.updateId, anyParty);
  assert.equal(update?.header.updateId, offer.updateId);
  assert.equal(update?.header.unit, "bank-a");
  assert.equal(sentBody<{ updateId: string }>(fake).updateId, offer.updateId);
});

test("updateById() returns null on UPDATE_NOT_FOUND: the participant holds no such update", async () => {
  const fake = replay(fixture("ledger/update-by-id-not-found"));
  assert.equal(await accessWith(fake.fetch).ledger("bank-a", reader).updateById(offer.updateId, anyParty), null);
});

test("updateById() does not read a bare 404 as no such update", async () => {
  const fake = replay({
    request: { method: "POST", path: "/v2/updates/update-by-id" },
    response: { status: 404, contentType: "text/plain", body: "Not Found" },
  });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", reader).updateById(offer.updateId, anyParty), { reason: "not-found" });
});

test("updateByOffset() sends the offset and returns the update", async () => {
  const fake = replay(fixture("ledger/update-by-offset"));
  const update = await accessWith(fake.fetch).ledger("bank-a", reader).updateByOffset(324, anyParty);
  assert.equal(update?.header.offset, 324);
  assert.equal(update?.header.updateId, tap.updateId);
  assert.equal(sentBody<{ offset: number }>(fake).offset, 324);
});

test("updateByOffset() returns null on UPDATE_NOT_FOUND", async () => {
  const fake = replay({ request: { method: "POST", path: "/v2/updates/update-by-offset" }, response: fixture("ledger/update-by-id-not-found").response });
  assert.equal(await accessWith(fake.fetch).ledger("bank-a", reader).updateByOffset(1, anyParty), null);
});

test("activeContracts() reads one page at an offset and returns the next page token", async () => {
  const fake = replay(fixture("ledger/active-contracts-page"), fixture("ledger/active-contracts-last-page"));
  const ledger = accessWith(fake.fetch).ledger("bank-a", reader);
  const first = await ledger.activeContracts({ atOffset: 331, filter: anyParty, pageSize: 2, pageToken: null });
  assert.equal(first.nextPageToken, "YWNzLTI=");
  assert.equal(first.contracts.length, 2);
  assert.deepEqual(first.contracts[1], {
    contractId: offerCreated?.contractId,
    templateId: offerCreated?.templateId,
    synchronizerId: offer.synchronizerId,
    signatories: offerCreated?.signatories,
    observers: offerCreated?.observers,
    payload: offerCreated?.createArgument,
    createdAtOffset: offer.offset,
  });
  const second = await ledger.activeContracts({ atOffset: 331, filter: anyParty, pageSize: 2, pageToken: first.nextPageToken });
  assert.deepEqual(second, { contracts: [], nextPageToken: null });
  assert.deepEqual(
    fake.seen.map((seen) => (seen.body as { activeAtOffset: number; pageToken?: string }).pageToken),
    [undefined, "YWNzLTI="],
  );
  assert.equal(sentBody<{ activeAtOffset: number }>(fake).activeAtOffset, 331);
});

test("an update of an unknown kind is a protocol error", async () => {
  const fake = replay({
    request: { method: "POST", path: "/v2/updates/update-by-id" },
    response: { status: 200, body: { update: { Mystery: { value: {} } } } },
  });
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", reader).updateById("x", anyParty), { reason: "protocol" });
});

test("an exercised event names the interface its choice came through, and null for a choice of the template", async () => {
  const { transactionFrom } = await import("./update-codec.ts");
  const exercised = (nodeId: number, choice: string, interfaceId?: string) => ({
    ExercisedEvent: {
      offset: 7,
      nodeId,
      contractId: `00c${nodeId}`,
      templateId: "1220aa:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules",
      ...(interfaceId === undefined ? {} : { interfaceId }),
      choice,
      choiceArgument: { transfer: { receiver: { id: "cip-112/burn" } } },
      actingParties: ["holder::1220"],
      consuming: false,
      witnessParties: ["holder::1220"],
      lastDescendantNodeId: nodeId,
      exerciseResult: null,
      packageName: "openzeppelin-token-cip112-v1",
    },
  });
  const update = transactionFrom(
    "wallet-a",
    {
      updateId: "1220ff",
      commandId: "c1",
      workflowId: "",
      effectiveAt: "2026-12-03T10:00:00Z",
      events: [exercised(0, "TransferFactory_Transfer", "1220bb:Splice.Api.Token.TransferInstructionV2:TransferFactory"), exercised(1, "TokenRules_OfferMint")],
      offset: 7,
      synchronizerId: "global::1220",
      recordTime: "2026-12-03T10:00:01Z",
    },
    "test",
  );
  const events = update.events as Extract<LedgerEvent, { kind: "exercised" }>[];
  assert.deepEqual(
    events.map((event) => [event.choice, event.interfaceId]),
    [
      ["TransferFactory_Transfer", "1220bb:Splice.Api.Token.TransferInstructionV2:TransferFactory"],
      ["TokenRules_OfferMint", null],
    ],
  );
  assert.deepEqual(events[0]?.argument, { transfer: { receiver: { id: "cip-112/burn" } } });
});
