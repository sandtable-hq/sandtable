import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineEntry, TopologyTimeline } from "./admin-types.ts";
import { filterMembers, filterTimelineEntries, isAdminTopology, logicalSynchronizerId, parseLimit, presentPropagation, uidOf } from "./admin-view.ts";

test("ids from the Ledger API, the snapshot, and the Admin API compare equal", () => {
  assert.equal(uidOf("PAR::bank-a::1220bb"), "bank-a::1220bb");
  assert.equal(uidOf("bank-a::1220bb"), "bank-a::1220bb");
  assert.equal(uidOf("MED::mediator::1220ff"), "mediator::1220ff");
  assert.equal(logicalSynchronizerId("global-domain::1220ff::34-0"), "global-domain::1220ff");
  assert.equal(logicalSynchronizerId("global-domain::1220ff"), "global-domain::1220ff");
});

function entry(id: string, overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    id,
    store: "synchronizer:s",
    mapping: "party-to-participant",
    key: id,
    serial: 1,
    operation: "add-replace",
    sequenced: null,
    validFrom: "2026-11-30T12:00:00.000000Z",
    validUntil: null,
    signedBy: [],
    hash: "1220",
    content: { kind: "party-to-participant", party: id, threshold: 1, participants: [] },
    units: [],
    seenBy: ["a"],
    missingAt: [],
    unknownAt: [],
    conflicting: [],
    ...overrides,
  };
}

test("timeline filters: store, mapping, unit, text, and the newest few", () => {
  const entries = [
    entry("alice::1220", { units: ["bank-a"] }),
    entry("bob::1220", { units: ["bank-b"], store: "authorized:bank-b/participant" }),
    entry("bank-a::1220", { mapping: "vetted-packages", content: { kind: "vetted-packages", participant: "bank-a::1220", packages: [] }, units: ["bank-a"] }),
  ];
  assert.deepEqual(
    filterTimelineEntries(entries, { unit: "bank-a" }).map((e) => e.id),
    ["alice::1220", "bank-a::1220"],
  );
  assert.deepEqual(
    filterTimelineEntries(entries, { store: "authorized:bank-b/participant" }).map((e) => e.id),
    ["bob::1220"],
  );
  assert.deepEqual(
    filterTimelineEntries(entries, { mapping: "vetted-packages" }).map((e) => e.id),
    ["bank-a::1220"],
  );
  assert.deepEqual(
    filterTimelineEntries(entries, { text: "BOB" }).map((e) => e.id),
    ["bob::1220"],
  );
  assert.equal(filterTimelineEntries(entries, { limit: 1 }).length, 1);
  assert.equal(parseLimit("2"), 2);
  assert.equal(parseLimit("two"), undefined);
  assert.equal(parseLimit(undefined), undefined);
});

test("propagation is ok only when every reader of the store holds the row", () => {
  assert.equal(presentPropagation({ seenBy: ["a", "b"], missingAt: [], unknownAt: [] }).tone, "ok");
  const missing = presentPropagation({ seenBy: ["a"], missingAt: ["b"], unknownAt: [] });
  assert.deepEqual([missing.tone, missing.label], ["attention", "missing on 1"]);
  const unknown = presentPropagation({ seenBy: ["a"], missingAt: [], unknownAt: ["c"] }, (reader) => `node ${reader}`);
  assert.deepEqual([unknown.tone, unknown.label], ["unknown", "1 unknown"]);
  assert.equal(unknown.title, "On node a. Unknown on node c, which could not be read.");
});

test("members filter by synchronizer id or its start; the topic's shape is checked", () => {
  const members = {
    readAt: "t",
    readers: [],
    failures: [],
    synchronizers: [
      { synchronizerId: "global-domain::1220", readers: [], sequencers: [], mediators: [], participants: [] },
      { synchronizerId: "private::1220", readers: [], sequencers: [], mediators: [], participants: [] },
    ],
  };
  assert.deepEqual(
    filterMembers(members, { synchronizer: "private" }).synchronizers.map((s) => s.synchronizerId),
    ["private::1220"],
  );
  assert.equal(filterMembers(members, {}).synchronizers.length, 2);
  const timeline: TopologyTimeline = { readAt: "t", readers: [], stores: [], entries: [], failures: [] };
  assert.equal(isAdminTopology({ members, timeline }), true);
  assert.equal(isAdminTopology({ members }), false);
  assert.equal(isAdminTopology(null), false);
});
