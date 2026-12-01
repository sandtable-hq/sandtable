import assert from "node:assert/strict";
import { test } from "node:test";
import { CALL_LOG_LIMIT, type AppCall, type AppInfo, type ApprovalInfo } from "../shared/types.ts";
import {
  ago,
  approvalSummary,
  approveStatement,
  callStatus,
  callsOf,
  callTime,
  canOpen,
  changedText,
  commandsText,
  formatBytes,
  formatDuration,
  needsReview,
  statusText,
  templateName,
  uiSummary,
  updatePath,
  withCall,
} from "./view.ts";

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

const appCall = (fields: Partial<AppCall> = {}): AppCall => ({
  seq: 1,
  at: "2026-12-01T10:00:00.000Z",
  app: "hello",
  user: "alice-app",
  unit: "bank-a",
  method: "POST",
  path: "/v2/commands/submit-and-wait-for-transaction",
  websocket: false,
  status: 200,
  durationMs: 120,
  commands: null,
  updateId: null,
  offset: null,
  error: null,
  ...fields,
});

test("a call says what it submitted, by template and choice", () => {
  assert.equal(templateName("#sandtable-hello:Hello:Token"), "Hello:Token");
  assert.equal(templateName("ee53be4f99ca:App:Thing"), "App:Thing");
  assert.equal(templateName("Thing"), "Thing");
  assert.equal(commandsText(null), null);
  assert.equal(commandsText([]), null);
  assert.equal(
    commandsText([
      { kind: "create", templateId: "#hello:Hello:Token", choice: null, argumentsBytes: 10 },
      { kind: "exercise", templateId: "#hello:Hello:Token", choice: "Offer", argumentsBytes: 2 },
    ]),
    "create Hello:Token, Hello:Token · Offer",
  );
});

test("a call's status is a word, a tone, and a shape: refused, failed, a stream, or no answer", () => {
  assert.deepEqual(callStatus(appCall()), { label: "200", tone: "ok", glyph: "dot" });
  assert.deepEqual(callStatus(appCall({ status: 404, error: { source: "node", code: "CONTRACT_NOT_FOUND", message: "" } })), {
    label: "404 failed",
    tone: "danger",
    glyph: "cross",
  });
  assert.deepEqual(callStatus(appCall({ status: 403, error: { source: "gateway", code: "forbidden", message: "" } })).label, "403 refused");
  assert.deepEqual(callStatus(appCall({ status: 101, websocket: true })).label, "stream");
  assert.equal(callStatus(appCall({ status: 502, error: { source: "gateway", code: "node-unreachable", message: "" } })).label, "502 unreachable");
  assert.deepEqual(callStatus(appCall({ status: null })), { label: "no answer", tone: "unknown", glyph: "question" });
});

test("durations, times, and the link to a call's transaction", () => {
  assert.equal(formatDuration(7.4), "7 ms");
  assert.equal(formatDuration(1400), "1.4 s");
  assert.equal(formatDuration(42_000), "42 s");
  assert.equal(formatDuration(180_000), "3 min");
  assert.match(callTime("2026-12-01T10:00:00.000Z"), /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(callTime("not a time"), "not a time");
  assert.equal(updatePath("bank-a", "1220ab"), "/ledger/units/bank-a/updates/1220ab");
});

test("calls arriving as events join the list newest first, once each, and at most 500 per app", () => {
  let calls: AppCall[] | undefined;
  for (let seq = 1; seq <= CALL_LOG_LIMIT + 3; seq++) calls = withCall(calls, appCall({ seq }));
  calls = withCall(calls, appCall({ seq: 9999, app: "other" }));
  calls = withCall(calls, appCall({ seq: 9999, app: "other" }));
  assert.equal(callsOf(calls ?? [], "hello").length, CALL_LOG_LIMIT);
  assert.equal(callsOf(calls ?? [], "hello")[0]?.seq, CALL_LOG_LIMIT + 3);
  assert.equal(callsOf(calls ?? [], "other").length, 1);
  assert.equal(calls?.[0]?.seq, 9999);
});
