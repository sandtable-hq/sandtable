import assert from "node:assert/strict";
import { test } from "node:test";
import { tooltipShift } from "./tooltip-shift.ts";

test("a tooltip that fits stays centered on its anchor", () => {
  assert.equal(tooltipShift({ left: 100, right: 300 }, 1440), 0);
});

test("near the left edge it slides right, near the right edge it slides left, keeping a margin", () => {
  assert.equal(tooltipShift({ left: -40, right: 160 }, 375), 48);
  assert.equal(tooltipShift({ left: 250, right: 400 }, 375), -33);
});

test("wider than the window, its start stays inside", () => {
  assert.equal(tooltipShift({ left: -10, right: 400 }, 375), 18);
});
