// The template's UI: pick who you are, send a note to another party, and acknowledge the notes sent
// to you. Replace it with your own; keep sandtable.js as it is.

import { connect } from "./sandtable.js";

// Template ids by package name: `#<name in daml/daml.yaml>:<module>:<template>`.
const NOTE = "#my-example:Main:Note";

/** @typedef {import("./sandtable.js").Contract} Contract */
/** @typedef {import("./sandtable.js").LedgerClient} LedgerClient */

/** @type {import("./sandtable.js").Sandtable} */
let sandtable;
/** Ledger clients by user id. @type {Map<string, LedgerClient>} */
const clients = new Map();
/** @type {string | null} */
let current = null;
/** What the current user sees: null when the last read failed and nothing was read before. @type {Contract[] | null} */
let contracts = null;
let busy = false;

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

start();

async function start() {
  try {
    sandtable = await connect();
  } catch (error) {
    $("facts").textContent = "Not connected";
    $("contracts").replaceChildren();
    showAlert("Could not connect to Sandtable", messageOf(error));
    return;
  }
  for (const user of sandtable.users) {
    try {
      clients.set(user.id, sandtable.as(user.id, user.unit));
    } catch (error) {
      showAlert(`${user.id} is not ready`, messageOf(error));
    }
  }
  current = clients.keys().next().value ?? null;
  document.title = sandtable.app.title;
  $("title").textContent = sandtable.app.title;
  $("facts").textContent = `Network ${sandtable.network} · validators ${sandtable.units.map((unit) => unit.id).join(", ")}`;
  $("send").addEventListener("submit", (event) => {
    event.preventDefault();
    send();
  });
  $("refresh").addEventListener("click", () => refresh());
  renderSwitcher();
  await refresh();
}

/** @param {string} user */
function choose(user) {
  current = user;
  contracts = null;
  renderSwitcher();
  refresh();
}

async function refresh() {
  const client = current === null ? undefined : clients.get(current);
  if (client === undefined) return;
  try {
    contracts = await client.activeContracts({ templateIds: [NOTE] });
    $("view-note").replaceChildren();
  } catch (error) {
    // A failed read says so. It never shows an empty list.
    $("view-note").replaceChildren(callout("danger", "Could not read the active contracts", messageOf(error)));
  }
  render(client);
}

async function send() {
  const client = current === null ? undefined : clients.get(current);
  const receiver = /** @type {HTMLSelectElement} */ ($("receiver")).value;
  const text = /** @type {HTMLInputElement} */ ($("text")).value.trim();
  if (client === undefined || client.party === null || busy || receiver === "" || text === "") return;
  await run(() => client.create(NOTE, { sender: client.party, receiver, text }));
}

/** @param {Contract} note */
async function acknowledge(note) {
  const client = current === null ? undefined : clients.get(current);
  if (client === undefined || busy) return;
  await run(() => client.exercise(NOTE, note.contractId, "Acknowledge"));
}

/** @param {() => Promise<unknown>} command */
async function run(command) {
  busy = true;
  $("alert").replaceChildren();
  $("send-button").setAttribute("aria-busy", "true");
  try {
    await command();
  } catch (error) {
    showAlert("The command failed", messageOf(error));
  } finally {
    busy = false;
    $("send-button").setAttribute("aria-busy", "false");
  }
  await refresh();
}

function renderSwitcher() {
  $("switcher").hidden = clients.size === 0;
  $("users").replaceChildren(
    ...[...clients.values()].map((client) => {
      const selected = client.user === current;
      const alias = client.party === null ? client.user : (sandtable.alias(client.party) ?? client.user);
      const button = el(
        "button",
        { className: "segment", type: "button" },
        el("span", {}, alias),
        el("span", { className: "where" }, el("span", {}, client.user), " ", el("span", {}, `· ${client.unit}`)),
      );
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(selected));
      button.addEventListener("click", () => choose(client.user));
      return button;
    }),
  );
}

/** @param {LedgerClient} client */
function render(client) {
  const name = (/** @type {unknown} */ party) => (typeof party === "string" ? (sandtable.alias(party) ?? party) : "?");
  const me = name(client.party);
  $("view-title").textContent = `What ${me} sees`;
  $("view-meta").textContent = `Active notes of ${client.user} on ${client.unit}`;

  // Everyone the app knows by alias, except you.
  const others = sandtable.units.flatMap((unit) => Object.entries(unit.parties)).filter(([, id]) => id !== client.party);
  $("receiver").replaceChildren(...others.map(([alias, id]) => el("option", { value: id }, alias)));

  const list = $("contracts");
  if (contracts === null) {
    list.replaceChildren();
    return;
  }
  if (contracts.length === 0) {
    list.replaceChildren(
      el("li", { className: "empty" }, el("strong", {}, `${me} sees no notes`), el("span", { className: "small" }, "Send one, or switch to its receiver.")),
    );
    return;
  }
  list.replaceChildren(
    ...contracts.map((note) => {
      const actions = [];
      if (note.payload.receiver === client.party) {
        const button = el("button", { className: "button small", type: "button" }, "Acknowledge");
        button.addEventListener("click", () => acknowledge(note));
        actions.push(button);
      }
      return el(
        "li",
        { className: "contract" },
        el("div", { className: "contract-head" }, el("strong", {}, String(note.payload.text)), ...actions),
        el(
          "dl",
          { className: "kv" },
          ...[
            ["From", name(note.payload.sender)],
            ["To", name(note.payload.receiver)],
          ].flatMap(([label, value]) => [el("dt", {}, label), el("dd", {}, value)]),
        ),
        el("div", { className: "id", title: note.contractId }, note.contractId),
      );
    }),
  );
}

/**
 * @param {"danger" | "warn"} tone
 * @param {string} title
 * @param {string} text
 */
function callout(tone, title, text) {
  return el("div", { className: `callout ${tone}` }, el("strong", {}, title), el("span", {}, text));
}

/**
 * @param {string} title
 * @param {string} text
 */
function showAlert(title, text) {
  const node = callout("danger", title, text);
  node.setAttribute("role", "alert");
  $("alert").replaceChildren(node);
}

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Creates an element. Text is set as text, never parsed as HTML: it comes from the ledger.
 * @param {string} tag
 * @param {Record<string, unknown>} props
 * @param {...(Node | string)} children
 * @returns {HTMLElement}
 */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}
