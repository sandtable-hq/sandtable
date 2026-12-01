import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acsPageOf,
  closeAnswer,
  compareIds,
  deliveryAnswer,
  describeClose,
  firstItem,
  idleAnswer,
  isCompletionOf,
  isTransaction,
  kib,
  parityAnswer,
  parityReads,
  positiveInt,
  seconds,
  streamReport,
  subprotocolNote,
  type Delivery,
  type ParityResult,
} from "./e15-proxy.ts";
import type { WsMessage } from "./ws-client.ts";

const message = (at: number, value: unknown): WsMessage => {
  const text = JSON.stringify(value);
  return { at, text, bytes: text.length, binary: false };
};
const checkpoint = (at: number, offset: number): WsMessage => message(at, { update: { OffsetCheckpoint: { value: { offset } } } });

test("numbers read as people say them", () => {
  assert.equal(seconds(1500), "1.5 s");
  assert.equal(seconds(150_000), "150 s");
  assert.equal(kib(500), "500 bytes");
  assert.equal(kib(2048), "2.0 KiB");
  assert.equal(kib(512_000), "500 KiB");
  assert.equal(positiveInt(undefined, 300), 300);
  assert.equal(positiveInt("120", 300), 120);
  assert.equal(positiveInt("0", 300), 300);
  assert.equal(positiveInt("abc", 300), 300);
  assert.equal(positiveInt(" ", 300), 300);
});

test("the parity reads cover the user's own record, the health endpoints, and an ACS page", () => {
  const reads = parityReads("alice-app", { page: true });
  assert.ok(reads.some((read) => read.path === "/v2/users/alice-app/rights"));
  assert.ok(reads.some((read) => read.path === "/livez"));
  const page = reads.find((read) => read.method === "POST");
  assert.deepEqual(page, { method: "POST", path: "/v2/state/active-contracts-page", body: { page: true } });
});

test("parityAnswer says how many reads matched, lists differences, and what it means", () => {
  const result = (path: string, differences: string[]): ParityResult => ({
    method: "GET",
    path,
    direct: { status: 200, bytes: 10, ms: 5 },
    gateway: { status: differences.length === 0 ? 200 : 502, bytes: 10, ms: 7 },
    differences,
  });
  const same = parityAnswer([result("/v2/version", []), result("/livez", [])], { before: 1, through: 2, after: 3 });
  assert.match(same, /^2 of 2 reads gave the same status/);
  assert.match(same, /2 ms per call/);
  assert.match(same, /passes a UI's plain HTTP calls through unchanged\.$/);
  const differs = parityAnswer([result("/v2/version", ["status 200 directly, 502 through the gateway"])], { before: 5, through: 4, after: 6 });
  assert.match(differs, /^0 of 1 reads.*GET \/v2\/version: status 200 directly, 502 through the gateway\./);
  assert.match(differs, /did not lie between/);
  assert.match(differs, /needs a fix/);
});

test("acsPageOf reads a page's contract ids and next token, and says what an error page holds", () => {
  const page = JSON.stringify({
    activeContracts: [
      { contractEntry: { JsActiveContract: { createdEvent: { contractId: "c1" }, synchronizerId: "s" } } },
      { contractEntry: { JsActiveContract: { createdEvent: { contractId: "c2" }, synchronizerId: "s" } } },
    ],
    nextPageToken: "next",
    activeAtOffset: 9,
  });
  assert.deepEqual(acsPageOf(page), { ids: ["c1", "c2"], next: "next" });
  assert.deepEqual(acsPageOf(JSON.stringify({ activeContracts: [], nextPageToken: "" })), { ids: [], next: null });
  assert.deepEqual(acsPageOf(JSON.stringify({ code: "PERMISSION_DENIED", cause: "no" })), { problem: "PERMISSION_DENIED: no" });
  assert.ok("problem" in acsPageOf("oops"));
});

test("compareIds counts what each side lacks", () => {
  assert.deepEqual(compareIds(["a", "b"], ["b", "a"]), { same: true, onlyLeft: 0, onlyRight: 0 });
  assert.deepEqual(compareIds(["a", "b", "c"], ["b", "d"]), { same: false, onlyLeft: 2, onlyRight: 1 });
});

test("streamReport says what a stream received and how it ended", () => {
  const open = streamReport({ label: "updates directly", openedAt: 0, messages: [checkpoint(1000, 1), checkpoint(16_000, 2)], pings: [], closed: null });
  assert.deepEqual(open, {
    label: "updates directly",
    messages: 2,
    kinds: { checkpoint: 2 },
    pings: 0,
    lastMessageAfterS: 16,
    closedAfterS: null,
    closedBy: null,
    closeCode: null,
    closeReason: "",
    clean: null,
    quietBeforeCloseS: null,
  });
  assert.equal(describeClose(open), "stayed open");
  const ended = streamReport({
    label: "silent through the gateway",
    openedAt: 0,
    messages: [],
    pings: [5000],
    closed: { by: "server", code: 1011, reason: "idle", clean: true, at: 60_000 },
  });
  assert.equal(ended.quietBeforeCloseS, 60);
  assert.equal(describeClose(ended), 'the server closed it with code 1011 ("idle") after 60 s, 60 s after its last message');
  const cut = streamReport({ label: "x", openedAt: 0, messages: [], pings: [], closed: { by: "network", code: null, reason: "", clean: false, at: 1000 } });
  assert.equal(describeClose(cut), "the connection ended without a close frame after 1 s, 1 s after its last message, not cleanly");
});

test("idleAnswer tells a stream the node ends from one the gateway ends", () => {
  const openReport = streamReport({ label: "updates directly", openedAt: 0, messages: [checkpoint(1000, 1)], pings: [], closed: null });
  const allOpen = idleAnswer([openReport], 150_000);
  assert.match(allOpen, /^Of 1 WebSockets kept idle for 150 s, 1 stayed open\./);
  assert.match(allOpen, /1 offset checkpoints and 0 pings/);
  assert.match(allOpen, /need not reconnect/);
  const closedAt = (label: string): ReturnType<typeof streamReport> =>
    streamReport({ label, openedAt: 0, messages: [], pings: [], closed: { by: "server", code: 1000, reason: "", clean: true, at: 60_000 } });
  assert.match(idleAnswer([openReport, closedAt("silent through the gateway")], 150_000), /the gateway ends idle streams the node keeps open/);
  assert.match(idleAnswer([closedAt("silent directly"), closedAt("silent through the gateway")], 150_000), /the node ends a stream that stays quiet/);
  const silentOnly = idleAnswer([openReport, closedAt("silent directly"), closedAt("silent through the gateway")], 150_000);
  assert.match(silentOnly, /the node closes a WebSocket that carries nothing for about 60 s/);
  assert.match(silentOnly, /a live stream's messages and checkpoints keep it open/);
});

test("closeAnswer counts clean closes and names the ones that were not", () => {
  const clean = { label: "updates through the gateway", closed: { by: "client" as const, code: 1000, reason: "", clean: true, at: 1 }, ms: 3 };
  assert.match(closeAnswer([clean]), /^1 of 1 WebSockets .* completed the closing handshake\. The node answered with code 1000\. So a page/);
  const lost = { label: "completions through the gateway", closed: { by: "client" as const, code: null, reason: "", clean: false, at: 1 }, ms: 10_000 };
  const gone = { label: "silent directly", closed: null, ms: null };
  const answer = closeAnswer([clean, lost, gone]);
  assert.match(answer, /^1 of 3/);
  assert.match(answer, /completions through the gateway: no close frame came back, code null\./);
  assert.match(answer, /silent directly: was not open any more\./);
  assert.match(answer, /must pass the close frames through/);
});

test("deliveryAnswer and subprotocolNote say who got the item and what a page must offer", () => {
  const got = (label: string, via: "direct" | "gateway", afterMs: number | null, opened = true, error: string | null = null): Delivery => ({
    label,
    via,
    opened,
    error,
    protocol: opened ? "daml.ws.auth" : null,
    afterMs,
  });
  const all = deliveryAnswer("updates", "alice's stream", [got("updates directly", "direct", 400), got("updates through the gateway", "gateway", 450)], 30_000);
  assert.match(all, /^alice's stream: updates directly got it 0\.4 s after the submission; updates through the gateway got it 0\.5 s after the submission\./);
  assert.match(all, /the gateway carries the updates stream/);
  const missing = deliveryAnswer("updates", "x", [got("updates directly", "direct", 400), got("updates through the gateway", "gateway", null)], 30_000);
  assert.match(missing, /opened but got nothing within 30 s/);
  assert.match(missing, /needs a fix/);
  const none = deliveryAnswer("updates", "x", [got("updates directly", "direct", null)], 30_000);
  assert.match(none, /delivered nothing directly either/);

  const note = subprotocolNote({
    gatewayNone: got("a page offering no subprotocol, through the gateway", "gateway", 500),
    gatewayAuth: got("a page offering daml.ws.auth, through the gateway", "gateway", 500),
    directTokenOnly: got("a page offering only its token, directly", "direct", null, false, "Protocol was not set in the opening handshake."),
  });
  assert.match(note, /^A page that offers no subprotocol opens through the gateway/);
  assert.match(note, /fails \(Protocol was not set in the opening handshake\.\): the node answers daml\.ws\.auth/);
});

test("firstItem finds a stream's transaction or completion by id", () => {
  const messages = [
    checkpoint(1, 5),
    message(2, { update: { Transaction: { value: { updateId: "u1", offset: 6 } } } }),
    message(3, { completionResponse: { Completion: { value: { commandId: "c1", offset: 6 } } } }),
  ];
  assert.equal(firstItem(messages, isTransaction("u1"))?.at, 2);
  assert.equal(firstItem(messages, isCompletionOf("c1"))?.at, 3);
  assert.equal(firstItem(messages, isCompletionOf("other")), null);
});
