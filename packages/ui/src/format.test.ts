import assert from "node:assert/strict";
import { test } from "node:test";
import { formatElapsed, truncateMiddle } from "./format.ts";
import { ICON_NAMES, iconParts, isIconName } from "./icons.ts";

test("truncateMiddle keeps both ends of a long value", () => {
  const id = "participant::1220a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7";
  assert.equal(truncateMiddle(id, 13, 4), "participant::…e6f7");
  assert.equal(truncateMiddle(id, 6, 0), "partic…");
});

test("truncateMiddle leaves short values alone", () => {
  assert.equal(truncateMiddle("bank-a", 10, 6), "bank-a");
  // Cutting 18 characters to 16 plus an ellipsis would hide one character: not worth it.
  assert.equal(truncateMiddle("abcdefghijklmnopqr", 10, 6), "abcdefghijklmnopqr");
  assert.equal(truncateMiddle("abcdefghijklmnopqrs", 10, 6), "abcdefghij…nopqrs");
  assert.equal(truncateMiddle("", 4, 4), "");
});

test("every icon has at least one path with drawing commands", () => {
  assert.ok(ICON_NAMES.length >= 24);
  for (const name of ICON_NAMES) {
    const parts = iconParts(name);
    assert.ok(parts.length > 0, name);
    for (const part of parts) assert.match(part.d, /^M[\d.\s-]/, `${name}: ${part.d}`);
  }
});

test("isIconName knows the set and nothing else", () => {
  assert.ok(isIconName("network"));
  assert.ok(isIconName("chevron-down"));
  assert.ok(!isIconName("toString"));
  assert.ok(!isIconName("logo"));
  assert.ok(!isIconName(3));
});

test("elapsed time reads as seconds, minutes, or hours", () => {
  assert.equal(formatElapsed(4_400), "4s");
  assert.equal(formatElapsed(125_000), "2m 05s");
  assert.equal(formatElapsed(3_720_000), "1h 02m");
  assert.equal(formatElapsed(-5), "0s");
});
