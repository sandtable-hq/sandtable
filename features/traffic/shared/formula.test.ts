// The cost formula. The first cases are upstream's own: Canton's EventCostCalculatorTest (Apache-2.0),
// at the tag the stack manifest's `trafficFormula` names, with the same sizes, recipients, factors,
// and expected costs. The rest are properties of the copy and the inverse Sandtable adds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { envelopeCost, eventCost, IDENTICAL_ENVELOPES_COUNT_ONCE_UP_TO, isUnlimited, protocolVersionOf, sizeOf, TrafficCostOverflow } from "./formula.ts";

test("upstream: 5 bytes to two recipients at factor 5000 cost 5 to write and 5 to read", () => {
  assert.deepEqual(envelopeCost(5, 2, 5000), { writeCost: 5, readCost: 5, cost: 10 });
});

test("upstream: a group recipient counts as its members, so the same envelope to a group of two costs the same", () => {
  // The caller resolves the group: AllMembersOfSynchronizer with two members is 2 recipients.
  assert.deepEqual(envelopeCost(5, 2, 5000), { writeCost: 5, readCost: 5, cost: 10 });
});

test("upstream: 25,000 bytes to 500 recipients at factor 200 does not overflow", () => {
  assert.deepEqual(envelopeCost(25_000, 500, 200), { writeCost: 25_000, readCost: 250_000, cost: 275_000 });
});

test("upstream: a product past 64 bits is refused, not wrapped", () => {
  assert.throws(() => envelopeCost(10_000_000, 1_000, 1_000_000_000), TrafficCostOverflow);
  assert.throws(() => envelopeCost(10_000_000, 1_000, 1_000_000_000), /Overflow in cost computation/);
});

test("upstream: the base event cost is added once per event", () => {
  assert.deepEqual(eventCost([{ size: 5, recipients: 2 }], { factor: 5000, baseEventCost: 350, protocolVersion: 34 }), {
    envelopes: [{ writeCost: 5, readCost: 5, cost: 10 }],
    total: 360,
  });
});

test("upstream: five identical envelopes count once up to protocol version 37, and five times after", () => {
  const envelopes = Array.from({ length: 5 }, () => ({ size: 42, recipients: 2, key: "same bytes, same recipients" }));
  const at = (protocolVersion: number) => eventCost(envelopes, { factor: 1, baseEventCost: 0, protocolVersion });
  assert.equal(at(IDENTICAL_ENVELOPES_COUNT_ONCE_UP_TO).total, 42);
  assert.equal(at(IDENTICAL_ENVELOPES_COUNT_ONCE_UP_TO + 1).total, 42 * 5);
  assert.equal(at(34).envelopes.length, 5, "every envelope is listed with its cost");
  // Envelopes without a key are never taken as identical.
  assert.equal(
    eventCost(
      [
        { size: 42, recipients: 2 },
        { size: 42, recipients: 2 },
      ],
      { factor: 1, baseEventCost: 0, protocolVersion: 34 },
    ).total,
    84,
  );
});

test("the read cost rounds down: at factor 4, an envelope to one recipient pays nothing to read under 2,500 bytes", () => {
  assert.equal(envelopeCost(2_499, 1, 4).readCost, 0);
  assert.equal(envelopeCost(2_500, 1, 4).readCost, 1);
  assert.equal(envelopeCost(2_536, 3, 4).cost, 2_536 + 3);
});

test("the inverse gives back every size, for any recipients and factor", () => {
  for (const factor of [1, 4, 200, 5000]) {
    for (const recipients of [0, 1, 2, 3, 7, 40, 500]) {
      for (const size of [0, 1, 146, 249, 250, 1_080, 2_536, 3_014, 25_000, 1_000_000]) {
        assert.equal(
          sizeOf(envelopeCost(size, recipients, factor).cost, recipients, factor),
          size,
          `${size} bytes, ${recipients} recipients, factor ${factor}`,
        );
      }
    }
  }
});

test("a cost no size gives is null: the recipients or the factor are not the ones charged with", () => {
  // At factor 4 and 10 recipients, 249 bytes cost 249 and 250 bytes cost 251: nothing costs 250.
  assert.equal(envelopeCost(249, 10, 4).cost, 249);
  assert.equal(envelopeCost(250, 10, 4).cost, 251);
  assert.equal(sizeOf(250, 10, 4), null);
});

test("sizes, recipients, and factors are whole numbers of 0 or more", () => {
  assert.throws(() => envelopeCost(-1, 1, 4), RangeError);
  assert.throws(() => envelopeCost(1.5, 1, 4), RangeError);
  assert.throws(() => sizeOf(10, -1, 4), RangeError);
});

test("a physical synchronizer id names its protocol version; a logical one does not", () => {
  assert.equal(protocolVersionOf("global-domain::1220e1ae::34-0"), 34);
  assert.equal(protocolVersionOf("global-domain::1220e1ae::38-2"), 38);
  assert.equal(protocolVersionOf("global-domain::1220e1ae"), null);
});

test("unlimited: the SV's members report a count past what a number holds, read as the largest exact one", () => {
  assert.equal(isUnlimited(Number.MAX_SAFE_INTEGER), true);
  assert.equal(isUnlimited(400_000), false);
});
