import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphParts, isObservedStatus, OBSERVED_STATUSES, presentStatus, toObservedStatus } from "./status.ts";

test("every status in PLAN.md section 7.3 has a presentation", () => {
  assert.deepEqual([...OBSERVED_STATUSES].sort(), [
    "absent",
    "creating",
    "degraded",
    "failed",
    "interrupted",
    "joining",
    "orphaned",
    "removing",
    "running",
    "stopped",
    "stray",
    "unknown",
  ]);
  for (const status of OBSERVED_STATUSES) {
    const p = presentStatus(status);
    assert.ok(p.label.length > 0, status);
    assert.ok(p.meaning.length > 0, status);
    assert.ok(glyphParts(p.glyph).length > 0, status);
  }
});

test("only operations in progress are busy", () => {
  const busy = OBSERVED_STATUSES.filter((s) => presentStatus(s).busy);
  assert.deepEqual(busy, ["creating", "joining", "removing"]);
});

test("unknown and absent never look alike", () => {
  const unknown = presentStatus("unknown");
  const absent = presentStatus("absent");
  assert.notEqual(unknown.tone, absent.tone);
  assert.notEqual(unknown.glyph, absent.glyph);
});

test("an unrecognized reading becomes unknown, never absent", () => {
  assert.equal(toObservedStatus("running"), "running");
  assert.equal(toObservedStatus("restarting"), "unknown");
  assert.equal(toObservedStatus(undefined), "unknown");
  assert.equal(toObservedStatus(null), "unknown");
  assert.equal(toObservedStatus(3), "unknown");
  assert.equal(isObservedStatus("absent"), true);
  assert.equal(isObservedStatus("ABSENT"), false);
});
