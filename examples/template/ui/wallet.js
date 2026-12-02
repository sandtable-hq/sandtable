// @ts-check
// wallet.js: connects an example's UI to a CIP-103 wallet, such as the one Sandtable offers on its
// Wallet screen, as a remote wallet. Optional: an example that only uses sandtable.js needs none.
//
// One ES module with no dependencies and no build step. Copy it into your UI folder. Call
// connectWallet from a click handler, because it opens the wallet's window first:
//
//   import { connectWallet } from "./wallet.js";
//   button.onclick = async () => {
//     const wallet = await connectWallet("http://127.0.0.1:<port>/api/v0/dapp"); // the Wallet screen's URL
//     const account = await wallet.primaryAccount();                           // the party you approved
//     const tx = await wallet.submit({ commands: [{ CreateCommand: { templateId, createArguments } }] });
//     const { updateId } = await tx.outcome;                                    // once you approve it in Sandtable
//   };
//
// It speaks the dApp API of CIP-103 (the Canton dApp Standard) the way the official dApp SDK's
// remote adapter does: JSON-RPC 2.0 over HTTP POST to the wallet's URL, events from `<url>/events`,
// and the connection handed to this page by the wallet's window with postMessage. Use the SDK
// (@canton-network/dapp-sdk) in an application of your own; this module shows the protocol in
// a few lines, and needs nothing installed.
//
// The canonical copy is examples/template/ui/wallet.js in the Sandtable repository.

// Message types of the wallet window's hand-over, as the dApp SDK sends and reads them.
const BROADCAST_ORIGIN = "SPLICE_WALLET_BROADCAST_ORIGIN";
const BROADCAST_ORIGIN_ACK = "SPLICE_WALLET_BROADCAST_ORIGIN_ACK";
const AUTH_SUCCESS = "SPLICE_WALLET_IDP_AUTH_SUCCESS";
// A connection or a transaction waits this long for its approval, as the dApp SDK does.
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const HANDSHAKE_EVERY_MS = 250;

/** A CIP-103 error: the JSON-RPC error's code, message, and data, or a problem on this side. */
export class WalletError extends Error {
  /**
   * @param {string} message
   * @param {number | null} [code] The JSON-RPC error code, such as 4001 for a rejection.
   * @param {unknown} [data]
   */
  constructor(message, code = null, data = undefined) {
    super(message);
    this.name = "WalletError";
    this.code = code;
    this.data = data;
  }
}

/**
 * A party the wallet acts as.
 * @typedef {object} WalletAccount
 * @property {string} partyId
 * @property {string} hint The alias the spec gives the party, such as "alice".
 * @property {boolean} primary
 * @property {string} networkId
 */

/**
 * What happened to a transaction, as the wallet reports it.
 * @typedef {{ status: "pending", commandId: string }
 *   | { status: "executed", commandId: string, payload: { updateId: string, completionOffset: number } }
 *   | { status: "failed", commandId: string, error: { code: number, message: string, data?: unknown } }} TxEvent
 */

/**
 * A transaction sent to the wallet.
 * @typedef {object} Submitted
 * @property {string} commandId
 * @property {string | null} userUrl The wallet's page for it, if the person wants to watch it there.
 * @property {Promise<{ updateId: string, completionOffset: number }>} outcome Resolves once it is
 *   executed; rejects with a WalletError when it is rejected, fails, or expires.
 */

/**
 * A message another window posted to this page.
 * @typedef {{ origin: string, source: unknown, data: unknown }} PostedMessage
 */

/**
 * The parts of the wallet's window this module uses.
 * @typedef {object} PopupWindow
 * @property {{ href: string }} location
 * @property {boolean} closed
 * @property {(message: unknown, targetOrigin: string) => void} postMessage
 * @property {() => void} close
 */

/**
 * The parts of the page's window this module uses.
 * @typedef {object} PageWindow
 * @property {{ origin: string }} location
 * @property {(url: string, target: string, features: string) => PopupWindow | null} open
 * @property {(type: "message", listener: (event: PostedMessage) => void) => void} addEventListener
 * @property {(type: "message", listener: (event: PostedMessage) => void) => void} removeEventListener
 */

/**
 * What connectWallet uses, when not the browser's own.
 * @typedef {object} ConnectOptions
 * @property {PageWindow} [window]
 * @property {typeof fetch} [fetch]
 * @property {new (url: string) => EventSource} [EventSource]
 * @property {number} [timeoutMs] How long to wait for the approval. Default 5 minutes.
 */

/**
 * Connects to a CIP-103 wallet at `rpcUrl`: asks it to connect, opens its window, and waits until the
 * person approves the connection (on Sandtable's Wallet screen). Call it from a click handler: the
 * browser lets a page open a window only then.
 * @param {string} rpcUrl
 * @param {ConnectOptions} [options]
 * @returns {Promise<Wallet>}
 */
export async function connectWallet(rpcUrl, options = {}) {
  const win = options.window ?? /** @type {{ window?: PageWindow }} */ (/** @type {unknown} */ (globalThis)).window;
  if (win === undefined) throw new WalletError("connectWallet runs in a page: it opens the wallet's window");
  const send = options.fetch ?? fetch;
  // Opened before anything is awaited, while the click still counts. A blocked window is said at
  // once, before the wallet is asked anything, so no request waits in Sandtable for nobody.
  const popup = win.open("about:blank", "wallet-popup", "popup,width=460,height=620");
  if (popup === null) throw new WalletError("The browser blocked the wallet's window. Allow pop-ups for this page, then connect again");
  try {
    const answer = /** @type {{ isConnected: boolean, userUrl?: string, reason?: string }} */ (await rpc(send, rpcUrl, null, "connect"));
    if (typeof answer.userUrl !== "string") throw new WalletError("The wallet gave no page to approve the connection on");
    popup.location.href = answer.userUrl;
    const granted = await handOver(win, popup, new URL(answer.userUrl).origin, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    return new Wallet(rpcUrl, granted.token, send, options.EventSource ?? EventSource, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  } catch (error) {
    popup.close();
    throw error;
  }
}

/**
 * Waits for the wallet's window to hand the connection over: tells it this page's origin until it
 * answers, then takes the session token it posts once the person approved.
 * @param {PageWindow} win
 * @param {PopupWindow} popup
 * @param {string} walletOrigin
 * @param {number} timeoutMs
 * @returns {Promise<{ token: string, sessionId: string | null }>}
 */
function handOver(win, popup, walletOrigin, timeoutMs) {
  return new Promise((resolve, reject) => {
    let acknowledged = false;
    const tell = () => {
      if (!acknowledged) popup.postMessage({ type: BROADCAST_ORIGIN, origin: win.location.origin }, walletOrigin);
      if (popup.closed) finish(new WalletError("The wallet's window was closed before the connection was approved", 4001));
    };
    const timer = setInterval(tell, HANDSHAKE_EVERY_MS);
    const deadline = setTimeout(() => finish(new WalletError("Nobody approved the connection in time", 4001)), timeoutMs);
    /** @param {PostedMessage} event */
    const onMessage = (event) => {
      if (event.origin !== walletOrigin || event.source !== popup) return;
      const data = /** @type {{ type?: unknown, token?: unknown, sessionId?: unknown } | null} */ (event.data);
      if (data?.type === BROADCAST_ORIGIN_ACK) acknowledged = true;
      if (data?.type === AUTH_SUCCESS && typeof data.token === "string") {
        finish(null, { token: data.token, sessionId: typeof data.sessionId === "string" ? data.sessionId : null });
      }
    };
    /**
     * @param {WalletError | null} error
     * @param {{ token: string, sessionId: string | null }} [granted]
     */
    const finish = (error, granted) => {
      clearInterval(timer);
      clearTimeout(deadline);
      win.removeEventListener("message", onMessage);
      if (error !== null || granted === undefined) reject(error ?? new WalletError("The wallet did not hand over the connection"));
      else resolve(granted);
    };
    win.addEventListener("message", onMessage);
    tell();
  });
}

let requests = 0;

/**
 * One JSON-RPC 2.0 call. A JSON-RPC error becomes a WalletError with its code.
 * @param {typeof fetch} send
 * @param {string} rpcUrl
 * @param {string | null} token
 * @param {string} method
 * @param {unknown} [params]
 * @returns {Promise<unknown>}
 */
async function rpc(send, rpcUrl, token, method, params) {
  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "application/json" };
  if (token !== null) headers["Authorization"] = `Bearer ${token}`;
  let response;
  try {
    response = await send(rpcUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requests, method, ...(params === undefined ? {} : { params }) }),
    });
  } catch (error) {
    throw new WalletError(`The wallet at ${rpcUrl} does not answer: ${error instanceof Error ? error.message : String(error)}. Is Sandtable running?`);
  }
  /** @type {{ result?: unknown, error?: { code: number, message: string, data?: unknown } }} */
  let body;
  try {
    body = /** @type {{ result?: unknown, error?: { code: number, message: string, data?: unknown } }} */ (await response.json());
  } catch {
    throw new WalletError(`The wallet answered ${method} with ${response.status} and no JSON-RPC answer`);
  }
  if (body.error) throw new WalletError(body.error.message, body.error.code, body.error.data);
  return body.result;
}

/** A connection to the wallet, after the person approved it. */
export class Wallet {
  #rpcUrl;
  #token;
  #send;
  #events;
  #timeoutMs;
  /** @type {Set<(event: TxEvent) => void>} */
  #txListeners = new Set();
  /** @type {Set<(accounts: WalletAccount[]) => void>} */
  #accountListeners = new Set();

  /**
   * @param {string} rpcUrl
   * @param {string} token The wallet's session token for this page. Never a ledger token.
   * @param {typeof fetch} send
   * @param {new (url: string) => EventSource} Source
   * @param {number} timeoutMs
   */
  constructor(rpcUrl, token, send, Source, timeoutMs) {
    this.#rpcUrl = rpcUrl;
    this.#token = token;
    this.#send = send;
    this.#timeoutMs = timeoutMs;
    // The dApp SDK's remote adapter reads events this way: a browser's EventSource cannot send a
    // header, so the wallet's session token goes in the address (Sandtable's decision 27).
    this.#events = new Source(`${rpcUrl}/events?token=${encodeURIComponent(token)}`);
    this.#events.addEventListener("txChanged", (event) => {
      const [tx] = /** @type {[TxEvent]} */ (JSON.parse(/** @type {MessageEvent} */ (event).data));
      for (const listener of this.#txListeners) listener(tx);
    });
    this.#events.addEventListener("accountsChanged", (event) => {
      const [accounts] = /** @type {[WalletAccount[]]} */ (JSON.parse(/** @type {MessageEvent} */ (event).data));
      for (const listener of this.#accountListeners) listener(accounts);
    });
  }

  /**
   * Any dApp API method, as this connection.
   * @param {string} method
   * @param {unknown} [params]
   */
  call(method, params) {
    return rpc(this.#send, this.#rpcUrl, this.#token, method, params);
  }

  /** @returns {Promise<WalletAccount[]>} */
  async accounts() {
    return /** @type {WalletAccount[]} */ (await this.call("listAccounts"));
  }

  /** The account the person picked for this page. @returns {Promise<WalletAccount>} */
  async primaryAccount() {
    return /** @type {WalletAccount} */ (await this.call("getPrimaryAccount"));
  }

  /**
   * Sends commands to run as the primary account, in the JSON Ledger API's command format. They run
   * once the person approves them, in Sandtable's Wallet screen.
   * @param {{ commands: unknown[], commandId?: string, actAs?: string[], readAs?: string[], disclosedContracts?: unknown[] }} params
   * @returns {Promise<Submitted>}
   */
  async submit(params) {
    const commandId = params.commandId ?? crypto.randomUUID();
    // Listening before sending: the wallet reports "pending" at once.
    /** @type {(event: TxEvent) => void} */
    let listener = () => undefined;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const outcome = new Promise((resolve, reject) => {
      listener = (event) => {
        if (event.commandId !== commandId) return;
        if (event.status === "executed") resolve(event.payload);
        else if (event.status === "failed") reject(new WalletError(event.error.message, event.error.code, event.error.data));
        else return;
        this.#txListeners.delete(listener);
        clearTimeout(timer);
      };
      timer = setTimeout(() => {
        this.#txListeners.delete(listener);
        reject(new WalletError(`No outcome for transaction ${commandId} in time`));
      }, this.#timeoutMs + 60_000);
    });
    this.#txListeners.add(listener);
    try {
      const answer = /** @type {{ userUrl?: string } | null} */ (await this.call("prepareExecute", { ...params, commandId }));
      return { commandId, userUrl: typeof answer?.userUrl === "string" ? answer.userUrl : null, outcome };
    } catch (error) {
      this.#txListeners.delete(listener);
      clearTimeout(timer);
      outcome.catch(() => undefined);
      throw error;
    }
  }

  /**
   * A read of the JSON Ledger API as the primary account, through the wallet.
   * @param {"GET" | "POST"} requestMethod
   * @param {string} resource Such as "/v2/state/ledger-end".
   * @param {unknown} [body]
   */
  ledger(requestMethod, resource, body) {
    return this.call("ledgerApi", { requestMethod, resource, ...(body === undefined ? {} : { body }) });
  }

  /** @param {(event: TxEvent) => void} listener @returns {() => void} Stops listening. */
  onTransaction(listener) {
    this.#txListeners.add(listener);
    return () => this.#txListeners.delete(listener);
  }

  /** @param {(accounts: WalletAccount[]) => void} listener @returns {() => void} Stops listening. */
  onAccountsChanged(listener) {
    this.#accountListeners.add(listener);
    return () => this.#accountListeners.delete(listener);
  }

  /** Ends the connection. The wallet forgets this page's session. */
  async disconnect() {
    try {
      await this.call("disconnect");
    } finally {
      this.#events.close();
    }
  }
}
