import assert from "node:assert/strict";
import { test } from "node:test";
import { HOST_STATUSES, OBSERVED_STATUSES, UNIT_ACTIVITIES, UNIT_STATUSES } from "@sandtable/model";
import { glyphParts, isObservedStatus, isUnitActivity, presentActivity, presentStatus, toObservedStatus } from "./status.ts";

test("every status of the model has a presentation", () => {
  for (const status of OBSERVED_STATUSES) {
    const p = presentStatus(status);
    assert.ok(p.label.length > 0, status);
    assert.ok(p.meaning.length > 0, status);
    assert.ok(glyphParts(p.glyph).length > 0, status);
  }
  // Unit and host statuses are subsets of the observed ones, so they are covered too.
  for (const status of [...UNIT_STATUSES, ...HOST_STATUSES]) assert.ok(isObservedStatus(status), status);
});

test("only operations in progress are busy", () => {
  const busy = OBSERVED_STATUSES.filter((s) => presentStatus(s).busy);
  assert.deepEqual(busy, ["creating", "joining", "removing"]);
});

test("unknown, absent, and departed never look alike", () => {
  const looks = (["unknown", "absent", "departed"] as const).map((s) => `${presentStatus(s).tone}/${presentStatus(s).glyph}`);
  assert.equal(new Set(looks).size, looks.length);
  assert.notEqual(presentStatus("unknown").tone, presentStatus("absent").tone);
});

test("the statuses a unit can have look different from each other, and so do a host's", () => {
  for (const list of [UNIT_STATUSES, HOST_STATUSES]) {
    const looks = new Map<string, string>();
    for (const status of list) {
      const p = presentStatus(status);
      // Busy statuses share the spinner on purpose: the word tells them apart.
      if (p.busy) continue;
      const key = `${p.tone}/${p.glyph}`;
      assert.equal(looks.get(key), undefined, `${status} looks like ${looks.get(key)}`);
      looks.set(key, status);
    }
  }
});

test("an unrecognized reading becomes unknown, never absent", () => {
  assert.equal(toObservedStatus("running"), "running");
  assert.equal(toObservedStatus("departed"), "departed");
  // An activity is not a status.
  assert.equal(toObservedStatus("restarting"), "unknown");
  assert.equal(toObservedStatus(undefined), "unknown");
  assert.equal(toObservedStatus(null), "unknown");
  assert.equal(toObservedStatus(3), "unknown");
  assert.equal(isObservedStatus("absent"), true);
  assert.equal(isObservedStatus("ABSENT"), false);
});

test("every activity of the model has a presentation, shown as busy", () => {
  for (const activity of UNIT_ACTIVITIES) {
    const p = presentActivity(activity);
    assert.equal(p.label, activity);
    assert.equal(p.tone, "busy");
    assert.ok(p.meaning.length > 0);
  }
  assert.equal(isUnitActivity("restarting"), true);
  assert.equal(isUnitActivity("running"), false);
});
