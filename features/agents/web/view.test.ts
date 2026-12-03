import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, nameProblem, revokeConsequences } from "./view.ts";

test("names: required, the shape the daemon takes, and not one in use", () => {
  assert.equal(nameProblem("claude-code", []), null);
  assert.match(nameProblem("", []) ?? "", /Give the agent a name/);
  assert.match(nameProblem("Claude Code", []) ?? "", /Lowercase/);
  assert.match(nameProblem("cursor", ["cursor"]) ?? "", /connected already/);
});

test("times read as people say them", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(ago("2026-12-01T11:59:50Z", now), "just now");
  assert.equal(ago("2026-12-01T11:59:00Z", now), "1 minute ago");
  assert.equal(ago("2026-12-01T11:15:00Z", now), "45 minutes ago");
  assert.equal(ago("2026-12-01T09:00:00Z", now), "3 hours ago");
  assert.equal(ago("2026-11-29T12:00:00Z", now), "2 days ago");
});

test("revoking says what it takes away", () => {
  assert.deepEqual(revokeConsequences("bot"), [
    "bot loses access at once, and its next call is refused.",
    "Its MCP setup stops working until you connect it again, with a new token.",
  ]);
});
