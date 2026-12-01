import assert from "node:assert/strict";
import { test } from "node:test";
import { describeHostMemory, describeMemoryUse, formatMiB, shareOf } from "./memory.ts";

test("memory is shown in GiB with one decimal", () => {
  assert.equal(formatMiB(7834), "7.7 GiB");
  assert.equal(formatMiB(0), "0.0 GiB");
});

test("shares are clamped, and a missing limit counts as full", () => {
  assert.equal(shareOf(50, 100), 0.5);
  assert.equal(shareOf(150, 100), 1);
  assert.equal(shareOf(-1, 100), 0);
  assert.equal(shareOf(1, 0), 1);
  assert.equal(shareOf(Number.NaN, 100), 1);
});

test("the network's memory use is stated against what Docker has", () => {
  assert.equal(describeMemoryUse({ usedMiB: 5530, dockerMiB: 7834 }), "5.4 GiB of 7.7 GiB available to Docker (71%).");
});

test("a host whose memory could not be read is unknown, not zero", () => {
  assert.equal(describeHostMemory(null, 4096), "unknown");
  assert.equal(describeHostMemory(1946, 4096), "1.9 GiB of 4.0 GiB");
  assert.equal(describeHostMemory(1946, null), "1.9 GiB, no limit");
});
