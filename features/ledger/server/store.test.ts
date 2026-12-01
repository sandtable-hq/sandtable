import assert from "node:assert/strict";
import { test } from "node:test";
import type { UpdateHeader } from "@sandtable/model";
import { headerOf } from "./collector.ts";
import { LedgerIndex } from "./store.ts";
import { ALICE, at, BOB, makeUpdate, T0 } from "./testing.ts";

const AT = at(T0);

function header(offset: number, parties = [ALICE]): UpdateHeader {
  return headerOf("bank-a", makeUpdate(offset, { parties }));
}

test("headers are keyed by offset: a second delivery is ignored, and order is kept", () => {
  const ix = new LedgerIndex().instance("bank-a", "i1", AT);
  ix.begin(0);
  assert.equal(ix.store([header(5), header(2), header(9)]), 3);
  assert.equal(ix.store([header(2), header(7), header(9)]), 1);
  assert.deepEqual(
    ix.page({ before: null, limit: 10, party: null }).headers.map((h) => h.offset),
    [9, 7, 5, 2],
  );
});

test("pages go backwards by offset and filter by witness", () => {
  const ix = new LedgerIndex().instance("bank-a", "i1", AT);
  ix.begin(0);
  ix.store([header(1), header(2, [BOB]), header(3, [ALICE, BOB]), header(4), header(5, [BOB])]);
  const first = ix.page({ before: null, limit: 2, party: null });
  assert.deepEqual(
    first.headers.map((h) => h.offset),
    [5, 4],
  );
  assert.equal(first.more, true);
  const second = ix.page({ before: 4, limit: 2, party: null });
  assert.deepEqual(
    second.headers.map((h) => h.offset),
    [3, 2],
  );
  assert.equal(ix.page({ before: 2, limit: 2, party: null }).more, false);
  const bob = ix.page({ before: null, limit: 5, party: BOB });
  assert.deepEqual(
    bob.headers.map((h) => h.offset),
    [5, 3, 2],
  );
  assert.equal(bob.more, false);
});

test("the cap evicts the oldest headers and moves where coverage starts", () => {
  const ix = new LedgerIndex({ maxHeaders: 3 }).instance("bank-a", "i1", AT);
  ix.begin(0);
  ix.store([1, 2, 3, 4, 5].map((o) => header(o)));
  assert.equal(ix.count, 3);
  assert.equal(ix.coverageStartOffset, 3);
  assert.equal(ix.coveredAfter, 2);
  // An evicted header delivered again is not stored: it would leave a hole in the covered range.
  assert.equal(ix.store([header(1)]), 0);
});

test("the byte cap evicts too", () => {
  const one = JSON.stringify(header(1)).length;
  const ix = new LedgerIndex({ maxBytes: one * 2 + 10 }).instance("bank-a", "i1", AT);
  ix.begin(0);
  ix.store([1, 2, 3, 4].map((o) => header(o)));
  assert.equal(ix.count, 2);
  assert.equal(ix.coveredAfter, 2);
});

test("a new instance of a unit makes the old one departed, and departed instances are capped", () => {
  const index = new LedgerIndex({ maxDeparted: 2 });
  const first = index.instance("bank-a", "i1", AT);
  first.begin(0);
  first.store([header(1)]);
  const second = index.instance("bank-a", "i2", at(T0 + 1000));
  assert.equal(first.departedAt, at(T0 + 1000));
  assert.equal(index.find("bank-a"), second);
  assert.deepEqual(
    index.statuses().map((s) => [s.instanceId, s.departed]),
    [
      ["i2", false],
      ["i1", true],
    ],
  );
  index.depart("bank-a", AT);
  assert.equal(index.find("bank-a"), second, "the newest departed instance");
  index.instance("bank-b", "j1", AT);
  index.depart("bank-b", AT);
  assert.equal(index.departedUnits().length, 2);
  assert.equal(index.find("bank-a"), second);
  assert.ok(!index.departedUnits().includes(first), "the oldest departure was dropped");
});

test("the index answers the model's CollectorService", () => {
  const index = new LedgerIndex();
  const ix = index.instance("bank-a", "i1", AT);
  ix.begin(0);
  ix.store([header(1), header(2, [BOB]), header(3)]);
  assert.deepEqual(
    index.headers({ unit: "bank-a", limit: 5, party: BOB }).map((h) => h.offset),
    [2],
  );
  assert.deepEqual(
    index.headers({ unit: "bank-a", limit: 1, beforeOffset: 3 }).map((h) => h.offset),
    [2],
  );
  assert.deepEqual(index.headers({ unit: "nobody", limit: 1 }), []);
  assert.equal(index.status()[0]?.source, "updates");
});
