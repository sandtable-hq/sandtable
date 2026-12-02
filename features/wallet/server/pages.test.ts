// The approval page's script, run in a sandbox with a fake window, document, and fetch: the dApp SDK's
// popup handshake, the hand-over of an approved connection to the dApp's window, and what it shows.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { TICKET_PATH } from "../shared/protocol.ts";
import { APPROVE_SCRIPT } from "./pages.ts";

const OWN = "http://127.0.0.1:52011";
const DAPP = "http://localhost:5173";

interface FakeElement {
  textContent: string;
  hidden: boolean;
  children: FakeElement[];
  replaceChildren(): void;
  appendChild(child: FakeElement): void;
}

function element(): FakeElement {
  const made: FakeElement = {
    textContent: "",
    hidden: false,
    children: [],
    replaceChildren() {
      made.children = [];
    },
    appendChild(child) {
      made.children.push(child);
    },
  };
  return made;
}

// Runs the script with `answers` as what the ticket call answers, one per call.
async function page(answers: unknown[], options: { hash?: string; opener?: boolean } = {}) {
  const posted: { message: unknown; target: string }[] = [];
  const asked: { url: string; body: unknown }[] = [];
  const elements: Record<string, FakeElement> = { title: element(), text: element(), details: element(), hint: element() };
  let onMessage: ((event: unknown) => void) | null = null;
  let closed = false;
  // Objects made inside the sandbox are copied out, so they compare as plain objects.
  const opener =
    options.opener === false
      ? null
      : { postMessage: (message: unknown, target: string) => posted.push({ message: JSON.parse(JSON.stringify(message)), target }) };
  const queue = [...answers];
  const window = {
    opener,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "message") onMessage = listener;
    },
    close: () => {
      closed = true;
    },
  };
  const sandbox = {
    window,
    location: { hash: options.hash ?? "#the-ticket", pathname: "/approve", origin: OWN },
    history: { replaceState: () => undefined },
    document: { getElementById: (id: string) => elements[id], createElement: () => element() },
    fetch: async (url: string, init: { body: string }) => {
      asked.push({ url, body: JSON.parse(init.body) as unknown });
      const next = queue.shift();
      if (next === undefined) return new Promise(() => undefined);
      return { ok: true, json: async () => next };
    },
    setTimeout: (run: () => void) => {
      run();
      return 0;
    },
    Math,
    JSON,
    Error,
  };
  runInNewContext(APPROVE_SCRIPT, sandbox);
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  return {
    posted,
    asked,
    elements,
    closed: () => closed,
    message: (event: unknown) => onMessage?.(event),
    opener,
  };
}

test("it answers the dApp SDK's handshake from the window that opened it, with the origin the schema requires", async () => {
  const run = await page([]);
  run.message({ source: run.opener, origin: DAPP, data: { type: "SPLICE_WALLET_BROADCAST_ORIGIN", origin: DAPP } });
  assert.deepEqual(run.posted, [{ message: { type: "SPLICE_WALLET_BROADCAST_ORIGIN_ACK", origin: OWN }, target: DAPP }]);
  // Not from the opener, or an origin that is not the sender's: ignored.
  run.message({ source: {}, origin: DAPP, data: { type: "SPLICE_WALLET_BROADCAST_ORIGIN", origin: DAPP } });
  run.message({ source: run.opener, origin: "https://evil.example", data: { type: "SPLICE_WALLET_BROADCAST_ORIGIN", origin: DAPP } });
  assert.equal(run.posted.length, 1);
});

test("an approved connection is handed to the dApp's window, at the origin that asked, and the window closes", async () => {
  const run = await page([
    { kind: "connect", state: "waiting", origin: DAPP, handedOver: false },
    { kind: "connect", state: "approved", origin: DAPP, handedOver: false, token: "stw_secret", sessionId: "s1" },
  ]);
  assert.deepEqual(
    run.asked.map((item) => [item.url, item.body]),
    [
      [TICKET_PATH, { ticket: "the-ticket", wait: false, handOver: true }],
      [TICKET_PATH, { ticket: "the-ticket", wait: true, handOver: true }],
    ],
  );
  assert.deepEqual(run.posted, [{ message: { type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token: "stw_secret", sessionId: "s1" }, target: DAPP }]);
  assert.equal(run.elements["title"]?.textContent, "Connected");
  assert.ok(run.closed());
});

test("while it waits, it says where to approve; a transaction shows what it does, then its outcome", async () => {
  const waiting = await page([{ kind: "connect", state: "waiting", origin: DAPP, handedOver: false }]);
  assert.equal(waiting.elements["title"]?.textContent, "Approve the connection in Sandtable");
  assert.match(waiting.elements["text"]?.textContent ?? "", /localhost:5173 asks to connect.*Wallet screen/);
  assert.equal(waiting.closed(), false);

  const tx = {
    kind: "transaction",
    origin: DAPP,
    account: { alias: "alice", unit: "bank-a", user: "alice-app", partyId: "alice::1" },
    commands: [{ kind: "exercise", templateId: "#hello:Hello:Token", choice: "Offer", contractId: "00abcdef0123456789abcdef", argumentsBytes: 4 }],
    updateId: null,
    error: null,
  };
  const run = await page([
    { ...tx, state: "waiting" },
    { ...tx, state: "executed", updateId: "1220abc" },
  ]);
  assert.equal(run.elements["title"]?.textContent, "Executed");
  assert.match(run.elements["text"]?.textContent ?? "", /update 1220abc/);
  assert.deepEqual(
    run.elements["details"]?.children[0]?.children.map((item) => item.textContent),
    ["As alice (alice-app on bank-a)", "Exercise Offer of #hello:Hello:Token on 00abcdef01234567…"],
  );
  assert.equal(run.posted.length, 0, "a transaction hands nothing over");
});

test("without an opener the page declines the token and posts nothing; without a ticket nothing is asked", async () => {
  const run = await page([{ kind: "connect", state: "approved", origin: DAPP, handedOver: false }], { opener: false });
  assert.equal(run.posted.length, 0);
  assert.deepEqual(run.asked[0]?.body, { ticket: "the-ticket", wait: false, handOver: false }, "it declines the token it could not pass on");
  assert.equal(run.elements["title"]?.textContent, "Approved");
  const none = await page([], { hash: "" });
  assert.equal(none.asked.length, 0);
  assert.equal(none.elements["title"]?.textContent, "Nothing to approve here");
});
