// The hello example's UI: act as the issuer, alice, or bob, run the three steps, and see the active
// contracts of whoever you are. Plain JavaScript and the DOM; sandtable.js does the ledger calls.

import { connect } from "./sandtable.js";

// Template ids by package name, as daml/daml.yaml names the package.
const TOKEN = "#sandtable-hello:Hello:Token";
const OFFER = "#sandtable-hello:Hello:TransferOffer";
// The users the spec declares for this app, by the role they play.
const ROLES = { issuer: "issuer-app", alice: "alice-app", bob: "bob-app" };
const POLL_MS = 5000;

/** @typedef {import("./sandtable.js").Contract} Contract */
/** @typedef {import("./sandtable.js").LedgerClient} LedgerClient */
/** @typedef {{ contracts: Contract[] | null, offset: number | null, error: string | null, readAt: Date | null }} View */

const state = {
  /** @type {import("./sandtable.js").Sandtable | null} */
  sandtable: null,
  /** Ledger clients by user id. @type {Map<string, LedgerClient>} */
  clients: new Map(),
  /** @type {string | null} */
  current: null,
  /** What each user sees. @type {Map<string, View>} */
  views: new Map(),
  /** The action that runs, if any. @type {string | null} */
  busy: null,
  /** @type {{ title: string, user: string, unit: string, updateId: string, offset: number, look: string } | null} */
  last: null,
  description: "A ticket to the hello concert",
  /** The token alice offers, when she holds several. @type {string | null} */
  chosenToken: null,
  reading: false,
};

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

start();

async function start() {
  try {
    state.sandtable = await connect();
  } catch (error) {
    $("facts").textContent = "Not connected";
    $("main").hidden = true;
    $("parties-card").hidden = true;
    showAlert("danger", "Could not connect to Sandtable", messageOf(error), { label: "Try again", run: () => location.reload() });
    return;
  }
  const sandtable = state.sandtable;
  for (const user of sandtable.users) {
    try {
      state.clients.set(user.id, sandtable.as(user.id, user.unit));
    } catch (error) {
      showAlert("warn", `${user.id} is not ready`, messageOf(error));
    }
  }
  const wanted = new URLSearchParams(location.hash.slice(1)).get("as");
  state.current = wanted !== null && state.clients.has(wanted) ? wanted : (state.clients.keys().next().value ?? null);

  document.title = sandtable.app.title;
  $("title").textContent = sandtable.app.title;
  renderFacts();
  renderParties();
  buildSteps();
  renderSwitcher();
  $("refresh").addEventListener("click", () => readAll());
  window.addEventListener("hashchange", () => {
    const user = new URLSearchParams(location.hash.slice(1)).get("as");
    if (user !== null && state.clients.has(user) && user !== state.current) choose(user);
  });
  await readAll();
  setInterval(() => {
    if (document.visibilityState === "visible" && state.busy === null) readAll();
  }, POLL_MS);
}

// ---- Reading the ledger ------------------------------------------------------------------------

// Reads what every declared user sees, so each step knows whether its party can act.
async function readAll() {
  if (state.reading) return;
  state.reading = true;
  try {
    await Promise.all([...state.clients.entries()].map(([user, client]) => read(user, client)));
  } finally {
    state.reading = false;
  }
  render();
}

/**
 * @param {string} user
 * @param {LedgerClient} client
 */
async function read(user, client) {
  const view = state.views.get(user) ?? { contracts: null, offset: null, error: null, readAt: null };
  try {
    // The ledger end first, so the offset shown is no later than the contracts read.
    const offset = await client.ledgerEnd();
    const contracts = await client.activeContracts({ templateIds: [TOKEN, OFFER] });
    state.views.set(user, { contracts, offset, error: null, readAt: new Date() });
  } catch (error) {
    // A failed read keeps what was read before and says so. It never shows an empty list.
    state.views.set(user, { ...view, error: messageOf(error) });
  }
}

// ---- Acting ------------------------------------------------------------------------------------

/**
 * Runs one command as the current user, then reads again.
 * @param {string} name What the action is, for the busy state and messages.
 * @param {(client: LedgerClient) => Promise<{ updateId: string, offset: number }>} command
 * @param {(result: { updateId: string, offset: number }, client: LedgerClient) => { title: string, look: string }} describe
 */
async function act(name, command, describe) {
  const client = state.current === null ? undefined : state.clients.get(state.current);
  if (client === undefined || state.busy !== null) return;
  state.busy = name;
  clearAlert();
  render();
  try {
    const result = await command(client);
    const { title, look } = describe(result, client);
    state.last = { title, look, user: client.user, unit: client.unit, updateId: result.updateId, offset: result.offset };
  } catch (error) {
    showAlert("danger", `Could not ${name}`, messageOf(error));
  } finally {
    state.busy = null;
  }
  await readAll();
}

function issue() {
  const sandtable = must(state.sandtable);
  const description = state.description.trim();
  if (description === "") {
    showAlert("warn", "Describe the token", "A token needs a description.");
    return;
  }
  act(
    "issue the token",
    (client) => client.create(TOKEN, { issuer: must(client.party), owner: sandtable.party("alice"), description }),
    (result, client) => ({
      title: `The issuer gave alice “${description}”`,
      look: `In Sandtable, open Ledger, pick ${client.unit}, and open offset ${result.offset}: one created Token, signed by the issuer and observed by alice. Its privacy view shows bank-b with no events: no party there is a stakeholder.`,
    }),
  );
}

/** @param {Contract} token */
function offer(token) {
  const sandtable = must(state.sandtable);
  act(
    "offer the token to bob",
    (client) => client.exercise(TOKEN, token.contractId, "Offer", { newOwner: sandtable.party("bob") }),
    (result, client) => ({
      title: "alice offered her token to bob",
      look: `In Sandtable, open Ledger, pick ${client.unit}, and open offset ${result.offset}: Offer archived alice's token and created a TransferOffer under it. In the privacy view, bank-b sees this transaction too, but only the offer's creation: bob is a stakeholder of the offer, not of the token.`,
    }),
  );
}

/**
 * @param {Contract} offerContract
 * @param {"Accept" | "Decline" | "Withdraw"} choice
 */
function answer(offerContract, choice) {
  const words = { Accept: "accept the offer", Decline: "decline the offer", Withdraw: "withdraw the offer" };
  act(
    words[choice],
    (client) => client.exercise(OFFER, offerContract.contractId, choice),
    (result, client) => ({
      title:
        choice === "Accept"
          ? "bob accepted: the token is his"
          : choice === "Decline"
            ? "bob declined: alice has her token back"
            : "alice withdrew the offer and has her token back",
      look:
        choice === "Accept"
          ? `In Sandtable, open Ledger, pick ${client.unit}, and open offset ${result.offset}: Accept archived the offer and created bob's token, signed by the issuer. Both validators see this transaction. alice sees bob's new token in it, because she signed the offer it came from, but it is not among her active contracts.`
          : `In Sandtable, open Ledger, pick ${client.unit}, and open offset ${result.offset}: ${choice} archived the offer and created alice's token again.`,
    }),
  );
}

// ---- Rendering ---------------------------------------------------------------------------------

function render() {
  renderSwitcher();
  renderSteps();
  renderView();
  renderLast();
}

function renderFacts() {
  const sandtable = must(state.sandtable);
  const facts = [
    ["Network", sandtable.network],
    ["App", sandtable.app.id],
    ["Validators", sandtable.units.map((unit) => unit.id).join(", ")],
  ];
  $("facts").replaceChildren(...facts.map(([label, value]) => el("span", {}, `${label} `, el("strong", {}, value))));
}

function renderParties() {
  const sandtable = must(state.sandtable);
  const rows = sandtable.units.flatMap((unit) =>
    Object.entries(unit.parties).map(([alias, id]) => el("tr", {}, el("td", {}, alias), el("td", {}, unit.id), el("td", { className: "party-id" }, id))),
  );
  $("parties").replaceChildren(...rows);
}

function renderSwitcher() {
  const sandtable = state.sandtable;
  if (sandtable === null || state.clients.size === 0) return;
  $("switcher").hidden = false;
  const buttons = [...state.clients.values()].map((client) => {
    const selected = client.user === state.current;
    const alias = client.party === null ? "no party" : (sandtable.alias(client.party) ?? "a party");
    const button = el(
      "button",
      { className: "segment", type: "button", role: "radio", ariaChecked: String(selected), tabIndex: selected ? 0 : -1 },
      el("span", {}, alias),
      el("span", { className: "where" }, el("span", {}, client.user), " ", el("span", {}, `· ${client.unit}`)),
    );
    button.addEventListener("click", () => choose(client.user));
    button.addEventListener("keydown", (event) => moveChoice(event, client.user));
    return button;
  });
  replaceIfChanged($("users"), JSON.stringify([state.current, state.busy]), buttons);
}

/**
 * Arrow keys move between the users, as in any radio group.
 * @param {KeyboardEvent} event
 * @param {string} user
 */
function moveChoice(event, user) {
  const users = [...state.clients.keys()];
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = users[(users.indexOf(user) + step + users.length) % users.length];
  if (next === undefined) return;
  choose(next);
  /** @type {HTMLElement | null} */ (document.querySelector('#users [aria-checked="true"]'))?.focus();
}

/** @param {string} user */
function choose(user) {
  state.current = user;
  history.replaceState(null, "", `#as=${encodeURIComponent(user)}`);
  render();
}

// The steps are built once, so the description field keeps its text and focus while the page reads
// the ledger again; only each step's state and actions are drawn again.
function buildSteps() {
  const field = el("input", { id: "description", value: state.description, autocomplete: "off", maxLength: 80 });
  field.addEventListener("input", () => (state.description = /** @type {HTMLInputElement} */ (field).value));
  const steps = [
    {
      id: "issue",
      role: "issuer",
      title: "The issuer gives alice a token",
      text: "The issuer signs the token and alice observes it. Both are hosted on bank-a, so bank-b receives nothing.",
      extra: el("div", { className: "field" }, el("label", { htmlFor: "description" }, "Description"), field),
    },
    {
      id: "offer",
      role: "alice",
      title: "alice offers it to bob",
      text: "Her token is archived, and a transfer offer takes its place, signed by the issuer and alice. bob, on bank-b, sees the offer but not the token it came from.",
    },
    {
      id: "accept",
      role: "bob",
      title: "bob accepts",
      text: "The offer is archived and bob's token is created, signed by the issuer. alice sees that transaction, but bob's token is not among her contracts.",
    },
  ];
  $("steps").replaceChildren(
    ...steps.map((step, index) =>
      el(
        "li",
        { className: "step", id: `step-${step.id}` },
        el("span", { className: "step-number", ariaHidden: "true" }, String(index + 1)),
        el(
          "div",
          { className: "step-body" },
          el("div", { className: "step-title" }, el("h3", {}, step.title), el("span", { id: `step-${step.id}-state` })),
          el("p", { className: "muted" }, step.text),
          step.extra ?? el("span", { hidden: true }),
          el("div", { className: "step-actions", id: `step-${step.id}-actions` }),
        ),
      ),
    ),
  );
}

function renderSteps() {
  const sandtable = state.sandtable;
  if (sandtable === null) return;
  const alice = partyOrNull("alice");
  const bob = partyOrNull("bob");
  const tokens = (contractsOf(ROLES.alice) ?? []).filter((contract) => contract.template === "Hello:Token" && contract.payload.owner === alice);
  const offers = (contractsOf(ROLES.bob) ?? []).filter((contract) => contract.template === "Hello:TransferOffer" && contract.payload.newOwner === bob);
  const chosen = tokens.find((token) => token.contractId === state.chosenToken) ?? tokens[0];

  drawStep("issue", ROLES.issuer, { ready: true, waiting: "" }, () => [button("Issue the token", "primary", "issue the token", issue)]);

  drawStep("offer", ROLES.alice, { ready: tokens.length > 0, waiting: "alice has no token yet: run step 1." }, () => {
    const parts = [];
    if (tokens.length > 1) {
      const select = el(
        "select",
        { id: "token-choice" },
        ...tokens.map((token) => el("option", { value: token.contractId, selected: token === chosen }, String(token.payload.description))),
      );
      select.addEventListener("change", () => (state.chosenToken = /** @type {HTMLSelectElement} */ (select).value));
      parts.push(el("div", { className: "field" }, el("label", { htmlFor: "token-choice" }, "Token"), select));
    }
    parts.push(button("Offer to bob", "primary", "offer the token to bob", () => chosen && offer(chosen)));
    return parts;
  });

  drawStep("accept", ROLES.bob, { ready: offers.length > 0, waiting: "bob has no offer yet: run step 2." }, () => {
    // Declining is on the offer itself, under what bob sees.
    const first = offers[0];
    if (first === undefined) return [];
    return [button(`Accept “${descriptionOf(first)}”`, "primary", "accept the offer", () => answer(first, "Accept"))];
  });
}

/**
 * Draws one step's state and actions. A step runs as the user of its role: as anyone else, it
 * offers to switch.
 * @param {string} id
 * @param {string} user
 * @param {{ ready: boolean, waiting: string }} condition
 * @param {() => HTMLElement[]} actions
 */
function drawStep(id, user, condition, actions) {
  const known = state.views.get(user)?.contracts != null || id === "issue";
  const declared = state.clients.has(user);
  const isCurrent = state.current === user;
  const ready = declared && known && condition.ready;
  $(`step-${id}`).dataset.state = ready ? "ready" : "waiting";

  /** @type {HTMLElement[]} */
  let parts;
  let badge;
  if (!declared) {
    badge = el("span", { className: "badge" }, "Not declared");
    parts = [el("p", { className: "muted small" }, `This app does not declare ${user} in sandtable.json.`)];
  } else if (!known) {
    badge = el("span", { className: "badge" }, "Unknown");
    parts = [el("p", { className: "muted small" }, `Could not read what ${user} sees yet.`)];
  } else if (!ready) {
    badge = el("span", { className: "badge" }, "Waiting");
    parts = [el("p", { className: "muted small" }, condition.waiting)];
  } else if (!isCurrent) {
    badge = el("span", { className: "badge accent" }, `Ready for ${user}`);
    parts = [button(`Act as ${user}`, "", null, () => choose(user))];
  } else {
    badge = el("span", { className: "badge ok" }, "Ready");
    parts = actions();
  }
  const signature = JSON.stringify([
    declared,
    known,
    ready,
    isCurrent,
    state.busy,
    id === "offer" ? (contractsOf(ROLES.alice) ?? []).map((c) => c.contractId) : null,
    id === "accept" ? (contractsOf(ROLES.bob) ?? []).map((c) => c.contractId) : null,
  ]);
  replaceIfChanged($(`step-${id}-state`), signature, [badge]);
  replaceIfChanged($(`step-${id}-actions`), signature, parts);
}

function renderView() {
  const sandtable = state.sandtable;
  const client = state.current === null ? undefined : state.clients.get(state.current);
  if (sandtable === null || client === undefined) return;
  const view = state.views.get(client.user);
  const who = client.party === null ? client.user : (sandtable.alias(client.party) ?? client.user);
  $("view-title").textContent = `What ${who} sees`;
  $("view-meta").textContent =
    view?.offset == null
      ? `Active contracts of ${client.user} on ${client.unit}`
      : `Active contracts of ${client.user} on ${client.unit}, at offset ${view.offset}`;

  // Unknown is not empty: a failed read says so, and keeps what was read before.
  const note = $("view-note");
  if (view?.error != null && view.contracts === null) {
    note.replaceChildren(callout("danger", `Could not read what ${who} sees`, view.error, { label: "Try again", run: () => readAll() }));
  } else if (view?.error != null && view.readAt !== null) {
    note.replaceChildren(callout("warn", `Showing what was read at ${view.readAt.toLocaleTimeString()}`, `The last read failed: ${view.error}`));
  } else {
    note.replaceChildren();
  }

  const list = $("contracts");
  if (view === undefined) return;
  if (view.contracts === null) {
    list.replaceChildren();
    return;
  }
  const contracts = view.contracts;
  const signature = JSON.stringify([client.user, contracts.map((contract) => contract.contractId), state.busy]);
  if (contracts.length === 0) {
    replaceIfChanged(list, signature, [
      el(
        "li",
        { className: "empty" },
        el("strong", {}, `${who} sees no tokens or offers`),
        el("span", { className: "small" }, "Only contracts this party signs or observes appear here."),
      ),
    ]);
    return;
  }
  replaceIfChanged(
    list,
    signature,
    contracts.map((contract) => contractItem(contract, client)),
  );
}

/**
 * @param {Contract} contract
 * @param {LedgerClient} client
 */
function contractItem(contract, client) {
  const sandtable = must(state.sandtable);
  const name = (/** @type {unknown} */ party) => (typeof party === "string" ? (sandtable.alias(party) ?? party) : "?");
  const isOffer = contract.template === "Hello:TransferOffer";
  const token = /** @type {Record<string, unknown>} */ (isOffer ? (contract.payload.token ?? {}) : contract.payload);
  const facts = isOffer
    ? [
        ["Description", String(token.description)],
        ["From", name(token.owner)],
        ["To", name(contract.payload.newOwner)],
        ["Issuer", name(token.issuer)],
      ]
    : [
        ["Description", String(token.description)],
        ["Owner", name(token.owner)],
        ["Issuer", name(token.issuer)],
      ];
  facts.push(["Signed by", contract.signatories.map(name).join(", ")]);
  if (contract.observers.length > 0) facts.push(["Seen by", contract.observers.map(name).join(", ")]);

  /** @type {HTMLElement[]} */
  const actions = [];
  if (isOffer && contract.payload.newOwner === client.party) actions.push(button("Decline", "small", "decline the offer", () => answer(contract, "Decline")));
  if (isOffer && token.owner === client.party) actions.push(button("Withdraw", "small", "withdraw the offer", () => answer(contract, "Withdraw")));

  return el(
    "li",
    { className: "contract" },
    el(
      "div",
      { className: "contract-head" },
      el("span", { className: "badge plain accent" }, isOffer ? "Transfer offer" : "Token"),
      actions.length > 0 ? el("div", { className: "step-actions" }, ...actions) : el("span", {}),
    ),
    el("dl", { className: "kv" }, ...facts.flatMap(([label, value]) => [el("dt", {}, label), el("dd", {}, value)])),
    el("div", { className: "id", title: contract.contractId }, contract.contractId),
  );
}

function renderLast() {
  const last = state.last;
  $("last").hidden = last === null;
  if (last === null) return;
  $("last-what").textContent = last.title;
  const facts = [
    ["Update id", last.updateId],
    ["Offset", `${last.offset} on ${last.unit}`],
    ["Acted as", `${last.user} on ${last.unit}`],
  ];
  $("last-facts").replaceChildren(
    ...facts.flatMap(([label, value]) => [el("dt", {}, label), el("dd", { className: label === "Update id" ? "mono" : "" }, value)]),
  );
  $("last-look").textContent = last.look;
}

// ---- Small helpers -----------------------------------------------------------------------------

/**
 * @param {string} label
 * @param {string} variant "primary", "small", or "" for a secondary button.
 * @param {string | null} action The action it runs, to show it busy.
 * @param {() => void} run
 */
function button(label, variant, action, run) {
  const busy = action !== null && state.busy === action;
  const node = el(
    "button",
    { className: `button ${variant}`.trim(), type: "button", disabled: state.busy !== null && action !== null, ariaBusy: String(busy) },
    label,
  );
  node.addEventListener("click", run);
  return node;
}

/**
 * @param {"danger" | "warn" | "ok"} tone
 * @param {string} title
 * @param {string} text
 * @param {{ label: string, run: () => void }} [action]
 */
function callout(tone, title, text, action) {
  const node = el("div", { className: `callout ${tone}` }, el("strong", {}, title), el("span", {}, text));
  if (action !== undefined) {
    const retry = el("button", { className: "button small", type: "button" }, action.label);
    retry.addEventListener("click", action.run);
    node.append(el("div", { className: "actions" }, retry));
  }
  return node;
}

/**
 * @param {"danger" | "warn" | "ok"} tone
 * @param {string} title
 * @param {string} text
 * @param {{ label: string, run: () => void }} [action]
 */
function showAlert(tone, title, text, action) {
  const node = callout(tone, title, text, action);
  node.setAttribute("role", "alert");
  const close = el("button", { className: "button ghost small", type: "button" }, "Dismiss");
  close.addEventListener("click", clearAlert);
  const actions = node.querySelector(".actions");
  if (actions === null) node.append(el("div", { className: "actions" }, close));
  else actions.append(close);
  $("alert").replaceChildren(node);
}

function clearAlert() {
  $("alert").replaceChildren();
}

/**
 * Replaces a node's children only when what they show changed, so focus and selection survive the
 * page reading the ledger again.
 * @param {HTMLElement} node
 * @param {string} signature
 * @param {Node[]} children
 */
function replaceIfChanged(node, signature, children) {
  if (node.dataset.signature === signature) return;
  node.dataset.signature = signature;
  node.replaceChildren(...children);
}

/**
 * A token's description, or the description of the token an offer holds.
 * @param {Contract} contract
 */
function descriptionOf(contract) {
  const token = /** @type {Record<string, unknown>} */ (contract.template === "Hello:TransferOffer" ? (contract.payload.token ?? {}) : contract.payload);
  return String(token.description ?? "");
}

/** @param {string} user */
function contractsOf(user) {
  return state.views.get(user)?.contracts ?? null;
}

/** @param {string} alias */
function partyOrNull(alias) {
  try {
    return must(state.sandtable).party(alias);
  } catch {
    return null;
  }
}

/**
 * @template T
 * @param {T | null | undefined} value
 * @returns {T}
 */
function must(value) {
  if (value === null || value === undefined) throw new Error("not connected");
  return value;
}

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Creates an element. Text children are set as text, never parsed as HTML: party ids and
 * descriptions come from the ledger.
 * @param {string} tag
 * @param {Record<string, unknown>} props
 * @param {...(Node | string)} children
 * @returns {HTMLElement}
 */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "ariaHidden" || key === "ariaChecked" || key === "ariaBusy") node.setAttribute(`aria-${key.slice(4).toLowerCase()}`, String(value));
    else if (key === "role") node.setAttribute("role", String(value));
    else /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (node))[key] = value;
  }
  node.append(...children);
  return node;
}
