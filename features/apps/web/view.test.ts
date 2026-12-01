import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppInfo, ApprovalInfo } from "../shared/types.ts";
import { ago, approvalSummary, approveStatement, canOpen, changedText, formatBytes, needsReview, statusText, uiSummary } from "./view.ts";

const app = (fields: Partial<AppInfo> = {}): AppInfo => ({
  id: "hello",
  title: "Hello",
  url: "http://127.0.0.1:20300/",
  port: 20300,
  status: "serving",
  detail: "",
  uiDir: "ui",
  units: ["bank-a"],
  users: ["alice-app"],
  ...fields,
});

const approval = (fields: Partial<ApprovalInfo>): ApprovalInfo => ({
  state: "not-approved",
  fingerprint: "a".repeat(64),
  approvedAt: null,
  approvedFingerprint: null,
  changed: [],
  problem: null,
  ...fields,
});

test("every status has a word, a tone, and a shape, so it never depends on color", () => {
  for (const status of ["serving", "not-approved", "waiting", "no-port", "failed"] as const) {
    const text = statusText(status);
    assert.ok(text.label.length > 0 && text.glyph.length > 0, status);
  }
  assert.equal(statusText("failed").tone, "danger");
});

test("an app can be opened once its gateway answers, approved or not", () => {
  assert.ok(canOpen(app()));
  assert.ok(canOpen(app({ status: "not-approved" })));
  assert.ok(!canOpen(app({ status: "waiting" })));
  assert.ok(!canOpen(app({ status: "no-port", url: null, port: null })));
});

test("sizes and UI folders read as a person says them", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(4300), "4.2 KiB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MiB");
  assert.equal(uiSummary(1, 50, 0), "1 file, 50 B");
  assert.equal(uiSummary(12, 49_152, 2), "12 files, 48 KiB; 2 symbolic links, never served");
  assert.equal(uiSummary(null, null, 0), "cannot be read");
});

test("approving says what it does, what it does not, and what a change does, before it runs", () => {
  const lines = approveStatement({ apps: [{ id: "hello" }] as never, dars: [{}] as never, units: [] });
  assert.match(lines[0] ?? "", /lets its app's gateway serve its UI and pass its ledger calls on/);
  assert.match(lines[1] ?? "", /Starts nothing by itself: its DAR reaches the validators when the network is brought up/);
  assert.match(lines[2] ?? "", /stop being served until you approve it again/);
  assert.match(approveStatement({ apps: [], dars: [], units: [] })[0] ?? "", /declares no app, so nothing is served/);
});

test("the approval's state is said with what changed", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(approvalSummary(approval({ state: "approved", approvedAt: "2026-12-01T11:55:00Z" }), now).body, "You approved this example 5 minutes ago.");
  const changed = approvalSummary(approval({ state: "changed", changed: ["the spec", "UI file ui/app.js"] }), now);
  assert.equal(changed.title, "Changed since you approved it");
  assert.equal(changed.body, "What changed: the spec, UI file ui/app.js. Its apps are not served until you approve it again.");
  assert.equal(approvalSummary(approval({ state: "unknown", problem: "trust.json is not JSON" }), now).tone, "unknown");
  assert.equal(changedText(["a", "b", "c", "d", "e", "f"]), "What changed: a, b, c, d, and 2 more.");
  assert.ok(needsReview({ approval: approval({}) }));
  assert.ok(!needsReview({ approval: approval({ state: "approved" }) }));
  assert.equal(ago("2026-11-20T00:00:00Z", now), "on 2026-11-20");
});
