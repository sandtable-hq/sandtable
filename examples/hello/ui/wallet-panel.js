// @ts-check
// The hello example's optional wallet panel: the same Token, issued through Sandtable's CIP-103
// wallet the way a dApp would, instead of through the app gateway as app.js does.
//
// The person pastes the URL from Sandtable's Wallet screen and connects. Sandtable asks them to
// approve the connection and pick an account, such as alice on bank-a. "Issue a token" then sends a
// create of Hello:Token with that party as issuer and owner; it runs once they approve it on the
// Wallet screen, and the steps and the contracts above show it after a refresh.

import { connectWallet, WalletError } from "./wallet.js";

const TOKEN = "#sandtable-hello:Hello:Token";
// Where the URL is remembered between visits. A wallet's URL stays the same for a network.
const URL_KEY = "hello.walletUrl";

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @type {import("./wallet.js").Wallet | null} */
let wallet = null;
/** @type {import("./wallet.js").WalletAccount | null} */
let account = null;

function remembered() {
  try {
    return localStorage.getItem(URL_KEY) ?? "";
  } catch {
    return "";
  }
}

function remember(/** @type {string} */ url) {
  try {
    localStorage.setItem(URL_KEY, url);
  } catch {
    // Private windows may refuse storage; the URL is then asked for again next time.
  }
}

/**
 * A short message under the form. Text only.
 * @param {"ok" | "warn" | "danger" | null} tone
 * @param {string} [title]
 * @param {string} [text]
 */
function note(tone, title = "", text = "") {
  const box = $("wallet-note");
  box.replaceChildren();
  if (tone === null) return;
  const callout = document.createElement("div");
  callout.className = `callout ${tone}`;
  const strong = document.createElement("strong");
  strong.textContent = title;
  callout.append(strong, ` ${text}`);
  box.append(callout);
}

function showSession() {
  const connected = wallet !== null && account !== null;
  $("wallet-session").hidden = !connected;
  $("wallet-form").hidden = connected;
  if (!connected || account === null) return;
  const rows = [
    ["Acting as", account.hint || "a party"],
    ["Party id", account.partyId],
    ["Network", account.networkId],
  ];
  $("wallet-account").replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
  $("wallet-issue").textContent = `Issue a token to ${account.hint || "yourself"} through the wallet`;
}

/**
 * One transaction's line, updated as the wallet reports it.
 * @param {string} commandId
 */
function txLine(commandId) {
  const item = document.createElement("li");
  item.dataset.commandId = commandId;
  $("wallet-txs").prepend(item);
  /** @param {string} text @param {string} [code] */
  const set = (text, code) => {
    item.replaceChildren(text);
    if (code !== undefined) {
      const tag = document.createElement("code");
      tag.textContent = code;
      item.append(" ", tag);
    }
  };
  return set;
}

async function connect(/** @type {SubmitEvent} */ event) {
  event.preventDefault();
  const input = /** @type {HTMLInputElement} */ ($("wallet-url"));
  const url = input.value.trim();
  if (url === "") return;
  const button = $("wallet-connect");
  button.setAttribute("aria-busy", "true");
  note("warn", "Waiting for you.", "Approve the connection on Sandtable's Wallet screen, and pick the party this page acts as.");
  try {
    // From the click: the wallet's window opens before anything is awaited.
    wallet = await connectWallet(url);
    remember(url);
    account = await wallet.primaryAccount();
    wallet.onAccountsChanged((accounts) => {
      account = accounts.find((item) => item.primary) ?? account;
      showSession();
    });
    note("ok", "Connected.", "Transactions this page sends wait for your approval on Sandtable's Wallet screen.");
    showSession();
  } catch (error) {
    wallet = null;
    account = null;
    note("danger", "Not connected.", messageOf(error));
  } finally {
    button.removeAttribute("aria-busy");
  }
}

async function issue() {
  if (wallet === null || account === null) return;
  const description = `Issued through the wallet at ${new Date().toLocaleTimeString()}`;
  const button = $("wallet-issue");
  button.setAttribute("aria-busy", "true");
  try {
    const sent = await wallet.submit({
      commands: [{ CreateCommand: { templateId: TOKEN, createArguments: { issuer: account.partyId, owner: account.partyId, description } } }],
    });
    const set = txLine(sent.commandId);
    set("Waiting for your approval on Sandtable's Wallet screen:", description);
    button.removeAttribute("aria-busy");
    try {
      const { updateId } = await sent.outcome;
      set("Executed as update", updateId);
      // The steps and contracts above read the ledger through the gateway; read them again.
      $("refresh").click();
    } catch (error) {
      set(`Not executed: ${messageOf(error)}`);
    }
  } catch (error) {
    note("danger", "Not sent.", messageOf(error));
  } finally {
    button.removeAttribute("aria-busy");
  }
}

async function disconnect() {
  const current = wallet;
  wallet = null;
  account = null;
  showSession();
  note(null);
  await current?.disconnect().catch(() => undefined);
}

function messageOf(/** @type {unknown} */ error) {
  if (error instanceof WalletError) {
    if (error.code === 4001) return `${error.message}. It was rejected, or nobody approved it.`;
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** @type {HTMLInputElement} */ ($("wallet-url")).value = remembered();
$("wallet-form").addEventListener("submit", (event) => void connect(/** @type {SubmitEvent} */ (event)));
$("wallet-issue").addEventListener("click", () => void issue());
$("wallet-disconnect").addEventListener("click", () => void disconnect());
