// Tests for the optional wallet client, examples/template/ui/wallet.js, against a stub CIP-103 wallet:
// the JSON-RPC answers, the wallet window's hand-over, and the event stream are played by hand, as
// features/wallet/server sends them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { connectWallet, WalletError, type Wallet } from "../template/ui/wallet.js";

const RPC = "http://127.0.0.1:61816/api/v0/dapp";
const WALLET_ORIGIN = "http://127.0.0.1:61816";
const PAGE_ORIGIN = "http://127.0.0.1:26300";
const TOKEN = "stw_session-token-for-this-page";
const ALICE = { partyId: "alice::1220abc", hint: "alice", primary: true, networkId: "canton:sandtable-hello" };

type Listener = (event: { origin: string; source: unknown; data: unknown }) => void;

// The page's window, and the wallet's window it opens.
function fakeWindows(options: { blocked?: boolean } = {}) {
  const listeners = new Set<Listener>();
  const posted: { message: unknown; target: string }[] = [];
  const popup = {
    closed: false,
    location: { href: "about:blank" },
    postMessage(message: unknown, target: string) {
      posted.push({ message, target });
    },
    close() {
      popup.closed = true;
    },
  };
  const win = {
    location: { origin: PAGE_ORIGIN },
    opened: [] as string[],
    open(url: string) {
      win.opened.push(url);
      return options.blocked ? null : popup;
    },
    addEventListener(type: string, listener: Listener) {
      if (type === "message") listeners.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      if (type === "message") listeners.delete(listener);
    },
  };
  // What the wallet's window posts to the page.
  const fromWallet = (data: unknown, origin = WALLET_ORIGIN, source: unknown = popup): void => {
    for (const listener of [...listeners]) listener({ origin, source, data });
  };
  return { win, popup, posted, fromWallet, listeners };
}

// The wallet's JSON-RPC endpoint.
function fakeRpc(answers: Record<string, unknown>) {
  const calls: { method: string; params: unknown; authorization: string | null }[] = [];
  const send = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params?: unknown };
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method: body.method, params: body.params, authorization: headers["Authorization"] ?? null });
    const answer = answers[body.method];
    const payload = answer instanceof WalletError ? { error: { code: answer.code, message: answer.message } } : { result: answer ?? null };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...payload }), { headers: { "Content-Type": "application/json" } });
  };
  return { send: send as typeof fetch, calls };
}

// The wallet's event stream.
class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly url: string;
  closed = false;
  readonly #listeners = new Map<string, Set<(event: { data: string }) => void>>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    const set = this.#listeners.get(type) ?? new Set();
    set.add(listener);
    this.#listeners.set(type, set);
  }
  emit(type: string, ...args: unknown[]): void {
    for (const listener of this.#listeners.get(type) ?? []) listener({ data: JSON.stringify(args) });
  }
  close(): void {
    this.closed = true;
  }
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function connected(answers: Record<string, unknown> = {}) {
  const windows = fakeWindows();
  const rpc = fakeRpc({
    connect: { isConnected: false, isNetworkConnected: true, userUrl: `${WALLET_ORIGIN}/approve#ticket-1` },
    getPrimaryAccount: ALICE,
    listAccounts: [ALICE],
    ...answers,
  });
  const connecting = connectWallet(RPC, {
    window: windows.win as never,
    fetch: rpc.send,
    EventSource: FakeEventSource as never,
    timeoutMs: 2_000,
  });
  await tick(300);
  windows.fromWallet({ type: "SPLICE_WALLET_BROADCAST_ORIGIN_ACK", origin: WALLET_ORIGIN });
  windows.fromWallet({ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token: TOKEN, sessionId: "session-1" });
  const wallet: Wallet = await connecting;
  return { wallet, windows, rpc, events: FakeEventSource.last as FakeEventSource };
}

test("connecting opens the wallet's window at once, tells it this page's origin, and takes the token it hands over", async () => {
  const { wallet, windows, rpc, events } = await connected();
  assert.deepEqual(windows.win.opened, ["about:blank"], "opened before anything was awaited, so a click still counts");
  assert.equal(windows.popup.location.href, `${WALLET_ORIGIN}/approve#ticket-1`);
  assert.ok(windows.posted.length >= 1);
  for (const post of windows.posted) {
    assert.deepEqual(post, { message: { type: "SPLICE_WALLET_BROADCAST_ORIGIN", origin: PAGE_ORIGIN }, target: WALLET_ORIGIN });
  }
  assert.equal(windows.listeners.size, 0, "it stops listening once it has the token");
  assert.equal(rpc.calls[0]?.authorization, null, "connect is asked without a token");
  assert.equal(events.url, `${RPC}/events?token=${encodeURIComponent(TOKEN)}`);

  assert.deepEqual(await wallet.primaryAccount(), ALICE);
  assert.equal(rpc.calls.at(-1)?.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(await wallet.accounts(), [ALICE]);
});

test("a message from another origin or another window is not taken for the wallet's", async () => {
  const windows = fakeWindows();
  const rpc = fakeRpc({ connect: { isConnected: false, isNetworkConnected: true, userUrl: `${WALLET_ORIGIN}/approve#t` } });
  const connecting = connectWallet(RPC, { window: windows.win as never, fetch: rpc.send, EventSource: FakeEventSource as never, timeoutMs: 600 });
  await tick(50);
  windows.fromWallet({ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token: "forged" }, "http://evil.example");
  windows.fromWallet({ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token: "forged" }, WALLET_ORIGIN, { other: "window" });
  await assert.rejects(connecting, (error: unknown) => error instanceof WalletError && /in time/.test(error.message));
  assert.ok(windows.popup.closed, "the wallet's window is closed when connecting fails");
});

test("a blocked window, a closed window, and a wallet that does not answer each say what to do", async () => {
  const blocked = fakeWindows({ blocked: true });
  await assert.rejects(
    connectWallet(RPC, {
      window: blocked.win as never,
      fetch: fakeRpc({ connect: { isConnected: false, userUrl: `${WALLET_ORIGIN}/approve#t` } }).send,
      EventSource: FakeEventSource as never,
    }),
    /blocked the wallet's window\. Allow pop-ups/,
  );
  assert.equal(blocked.win.opened.length, 1);

  const closing = fakeWindows();
  const connecting = connectWallet(RPC, {
    window: closing.win as never,
    fetch: fakeRpc({ connect: { isConnected: false, userUrl: `${WALLET_ORIGIN}/approve#t` } }).send,
    EventSource: FakeEventSource as never,
    timeoutMs: 5_000,
  });
  await tick(50);
  closing.popup.closed = true;
  await assert.rejects(connecting, (error: unknown) => error instanceof WalletError && error.code === 4001 && /closed before/.test(error.message));

  const down = fakeWindows();
  await assert.rejects(
    connectWallet(RPC, {
      window: down.win as never,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      EventSource: FakeEventSource as never,
    }),
    /does not answer: fetch failed\. Is Sandtable running\?/,
  );
});

test("a submitted transaction resolves once executed, and rejects with the wallet's error when it fails", async () => {
  const { wallet, rpc, events } = await connected({ prepareExecute: { userUrl: `${WALLET_ORIGIN}/approve#tx` } });
  const commands = [
    { CreateCommand: { templateId: "#sandtable-hello:Hello:Token", createArguments: { issuer: ALICE.partyId, owner: ALICE.partyId, description: "x" } } },
  ];

  const seen: string[] = [];
  wallet.onTransaction((event) => seen.push(event.status));
  const sent = await wallet.submit({ commands });
  assert.equal(sent.userUrl, `${WALLET_ORIGIN}/approve#tx`);
  const call = rpc.calls.at(-1);
  assert.equal(call?.method, "prepareExecute");
  assert.deepEqual(call?.params, { commands, commandId: sent.commandId });
  events.emit("txChanged", { status: "pending", commandId: sent.commandId });
  events.emit("txChanged", { status: "executed", commandId: "someone-else", payload: { updateId: "other", completionOffset: 1 } });
  events.emit("txChanged", { status: "executed", commandId: sent.commandId, payload: { updateId: "1220abc", completionOffset: 45 } });
  assert.deepEqual(await sent.outcome, { updateId: "1220abc", completionOffset: 45 });
  assert.deepEqual(seen, ["pending", "executed", "executed"]);

  const failing = await wallet.submit({ commands, commandId: "my-command" });
  assert.equal(failing.commandId, "my-command");
  events.emit("txChanged", { status: "failed", commandId: "my-command", error: { code: 4001, message: "You rejected the transaction" } });
  await assert.rejects(
    failing.outcome,
    (error: unknown) => error instanceof WalletError && error.code === 4001 && error.message === "You rejected the transaction",
  );
});

test("errors come back with their CIP-103 code; ledger reads and disconnecting go through the wallet", async () => {
  const { wallet, rpc, events } = await connected({
    signMessage: new WalletError("Local parties hold no key", 4200),
    ledgerApi: { offset: 45 },
    disconnect: null,
  });
  await assert.rejects(wallet.call("signMessage", { message: "hi" }), (error: unknown) => error instanceof WalletError && error.code === 4200);
  assert.deepEqual(await wallet.ledger("GET", "/v2/state/ledger-end"), { offset: 45 });
  assert.deepEqual(rpc.calls.at(-1)?.params, { requestMethod: "GET", resource: "/v2/state/ledger-end" });

  const changed: unknown[] = [];
  wallet.onAccountsChanged((accounts) => changed.push(accounts));
  events.emit("accountsChanged", [{ ...ALICE, primary: false }]);
  assert.deepEqual(changed, [[{ ...ALICE, primary: false }]]);

  await wallet.disconnect();
  assert.equal(rpc.calls.at(-1)?.method, "disconnect");
  assert.ok(events.closed, "the event stream is closed");
});
