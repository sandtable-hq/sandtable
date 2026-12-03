// Bytes priced at a public network's snapshot. The fees are Splice's defaults (spike F27); the coin
// price and the round's traffic price are made up.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TrafficSnapshot } from "@sandtable/model";
import { ageInDays, coin, isStale, priceBytes, pricePerMb, STALE_AFTER_DAYS, usd } from "./pricing.ts";

const SNAPSHOT: TrafficSnapshot = {
  network: "mainnet",
  readAt: "2026-12-02T12:00:00.000Z",
  source: { kind: "scan", url: "https://scan.example.org" },
  fees: {
    burstAmount: 400_000,
    burstWindowSeconds: 1200,
    extraTrafficPrice: "16.67",
    readVsWriteScalingFactor: 4,
    minTopupAmount: 200_000,
    effectiveFrom: null,
  },
  round: { number: 12345, amuletPrice: "0.005", trafficPrice: null, opensAt: "2026-12-02T10:00:00Z" },
  svs: 13,
  assumed: { baseEventCost: 0, freeConfirmationResponses: true, protocolVersion: null, why: "Scan does not publish them." },
};

test("the price per MB: the round's traffic price when it sets one, otherwise the extra traffic price", () => {
  assert.deepEqual(pricePerMb(SNAPSHOT), { usd: 16.67, from: "fees" });
  assert.deepEqual(pricePerMb({ ...SNAPSHOT, round: { ...SNAPSHOT.round, trafficPrice: "60" } }), { usd: 60, from: "round" });
});

test("a transaction's bytes in USD and coin, how many the free allowance takes, and the smallest top-up", () => {
  // E23's two-validators transaction: 2,973 bytes.
  const priced = priceBytes(2973, SNAPSHOT);
  assert.ok(Math.abs(priced.usd - 0.04955991) < 1e-9);
  assert.ok(Math.abs(priced.coin - 9.911982) < 1e-6);
  assert.equal(priced.freePerWindow, 134);
  assert.equal(priced.windowSeconds, 1200);
  assert.equal(priced.minTopup.bytes, 200_000);
  assert.ok(Math.abs(priced.minTopup.usd - 3.334) < 1e-9);
  assert.ok(Math.abs(priced.minTopup.coin - 666.8) < 1e-6);
  // A coin price of 0 leaves coin unknown, never infinite.
  assert.ok(Number.isNaN(priceBytes(2973, { ...SNAPSHOT, round: { ...SNAPSHOT.round, amuletPrice: "0" } }).coin));
  assert.equal(priceBytes(0, SNAPSHOT).freePerWindow, 0);
});

test("a snapshot's age in whole days, and stale past 30", () => {
  assert.equal(ageInDays(SNAPSHOT, new Date("2026-12-02T23:00:00Z")), 0);
  assert.equal(ageInDays(SNAPSHOT, new Date("2026-12-12T12:00:00Z")), 10);
  assert.equal(isStale(SNAPSHOT, new Date("2027-01-01T12:00:00Z")), false, `${STALE_AFTER_DAYS} days is not past it`);
  assert.equal(isStale(SNAPSHOT, new Date("2027-01-02T12:00:00Z")), true);
  assert.equal(ageInDays(SNAPSHOT, new Date("2026-11-01T00:00:00Z")), 0, "a reading from the future is 0 days old");
});

test("words: dollars to four significant digits below one, cents above, coin", () => {
  assert.equal(usd(0.04955991), "$0.04956");
  assert.equal(usd(0.5), "$0.5");
  assert.equal(usd(3.334), "$3.33");
  assert.equal(usd(1234.5), "$1,234.50");
  assert.equal(usd(Number.NaN), "unknown");
  assert.equal(coin(9.911982), "9.912 CC");
  assert.equal(coin(666.8), "667 CC");
  assert.equal(coin(Number.NaN), "unknown");
});
