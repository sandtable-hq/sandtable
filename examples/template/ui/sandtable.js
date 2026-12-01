// @ts-check
// sandtable.js: connects an example's UI to the ledger through Sandtable's app gateway.
//
// One ES module with no dependencies and no build step. Copy it into your UI folder and load it
// from a <script type="module">:
//
//   import { connect } from "./sandtable.js";
//   const sandtable = await connect();               // reads /sandtable/app.json
//   const alice = sandtable.as("alice-app");          // acts as that ledger user, on its unit
//   const contracts = await alice.activeContracts({ templateIds: ["#my-example:Main:Note"] });
//   await alice.create("#my-example:Main:Note", { sender: alice.party, receiver: sandtable.party("bob"), text: "Hi" });
//
// Every ledger call goes to /sandtable/ledger/<unit>/<user>/<path> on the page's own origin. The
// gateway forwards it to the unit's JSON Ledger API with a token for the user, so the page never
// holds a token or an address. The request and response shapes are the JSON Ledger API's (v2), as
// Sandtable itself uses them.
//
// The canonical copy is examples/template/ui/sandtable.js in the Sandtable repository.

/** The app.json version this module reads. */
export const APP_JSON_VERSION = 1;

const DEFAULT_TIMEOUT_MS = 60_000;
const PAGE_SIZE = 200;
// More pages than any local network has. A list that keeps going is reported, not followed forever.
const MAX_PAGES = 1000;
const LEDGER_EFFECTS = "TRANSACTION_SHAPE_LEDGER_EFFECTS";
const WILDCARD = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };

/**
 * What app.json says about the app.
 * @typedef {object} AppInfo
 * @property {string} id
 * @property {string} title The app's title, or its id when the spec gives none.
 */

/**
 * A unit the app reaches, with the parties it hosts by alias.
 * @typedef {object} AppUnit
 * @property {string} id
 * @property {Record<string, string>} parties Party ids by alias.
 */

/**
 * A ledger user the app may act as, on one unit, with its rights as party aliases.
 * @typedef {object} AppUser
 * @property {string} id
 * @property {string} unit
 * @property {string | null} primaryParty An alias, or null.
 * @property {string[]} actAs Aliases.
 * @property {string[]} readAs Aliases.
 */

/**
 * @typedef {object} ConnectOptions
 * @property {string} [base] Where the gateway is. Defaults to the page's own origin.
 * @property {(input: string, init: RequestInit) => Promise<Response>} [fetch] Defaults to the global fetch.
 * @property {number} [timeoutMs] How long one request may take. Defaults to 60 seconds.
 */

/**
 * An active contract, as the node returns it.
 * @typedef {object} Contract
 * @property {string} contractId
 * @property {string} templateId As the node writes it: `<package id>:<module>:<entity>`.
 * @property {string} template The module and entity, such as `Main:Note`.
 * @property {string | null} packageName
 * @property {Record<string, unknown>} payload The create argument, as JSON.
 * @property {string[]} signatories
 * @property {string[]} observers
 * @property {string | null} createdAt
 * @property {number | null} offset The offset of the transaction that created it.
 * @property {string} synchronizerId
 */

/**
 * @typedef {object} SubmitOptions
 * @property {string[]} [actAs] Party ids. Defaults to the user's primary party.
 * @property {string[]} [readAs] Party ids. Defaults to the parties the user may read as.
 * @property {string} [commandId] Defaults to a new id for every call.
 */

/**
 * A transaction as the JSON Ledger API returns it, in the ledger-effects shape: `updateId`,
 * `offset`, `recordTime`, and `events`, each `{ CreatedEvent }`, `{ ExercisedEvent }`, or
 * `{ ArchivedEvent }`.
 * @typedef {Record<string, unknown> & { updateId: string, offset: number, events: Record<string, unknown>[] }} Transaction
 */

/**
 * A failed call. `message` says what failed and what to do about it.
 */
export class SandtableError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string | null, details?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = "SandtableError";
    /** The HTTP status, or 0 when no answer arrived. */
    this.status = options.status ?? 0;
    /** The upstream or gateway error code, such as CONTRACT_NOT_FOUND, or null. */
    this.code = options.code ?? null;
    /** The error body, when there was one. */
    this.details = options.details ?? null;
  }
}

/**
 * Reads /sandtable/app.json and returns what the app may reach and act as.
 * @param {ConnectOptions} [options]
 */
export async function connect(options = {}) {
  const http = transport(options);
  const what = "GET /sandtable/app.json";
  const answer = await http.send("GET", "/sandtable/app.json", undefined, what);
  if (!answer.ok) throw appJsonError(answer, what);
  const body = parse(answer.text);
  if (body === undefined) throw new SandtableError(`${what} did not answer JSON. ${NOT_THE_GATEWAY}`, { status: answer.status });
  return new Sandtable(readAppJson(body), http);
}

const NOT_THE_GATEWAY =
  "This page is not served by Sandtable's app gateway. Open the example with `sandtable open <folder>` and use the app's address it prints. With a dev server of your own, forward /sandtable to that address.";

/** What the app may reach and act as, from app.json. */
export class Sandtable {
  /** @type {Transport} */
  #http;

  /**
   * @param {{ version: number, app: AppInfo, network: string, units: AppUnit[], users: AppUser[] }} appJson
   * @param {Transport} http
   */
  constructor(appJson, http) {
    this.#http = http;
    this.version = appJson.version;
    this.app = appJson.app;
    this.network = appJson.network;
    this.units = appJson.units;
    this.users = appJson.users;
  }

  /**
   * The party id of an alias, on the given unit or on whichever unit hosts it.
   * @param {string} alias
   * @param {string} [unit]
   * @returns {string}
   */
  party(alias, unit) {
    const units = unit === undefined ? this.units : this.units.filter((entry) => entry.id === unit);
    if (unit !== undefined && units.length === 0)
      throw new SandtableError(`This app does not reach unit "${unit}". It reaches ${list(this.units.map((entry) => entry.id))}.`);
    for (const entry of units) {
      const id = entry.parties[alias];
      if (id !== undefined) return id;
    }
    const known = units.flatMap((entry) => Object.keys(entry.parties));
    const where = unit === undefined ? "on the units this app reaches" : `on ${unit}`;
    throw new SandtableError(
      `No party has the alias "${alias}" ${where}. ${known.length > 0 ? `Known aliases: ${list(known)}.` : "None is allocated yet."} A party the spec declares appears once Sandtable has seeded its unit: wait for the plan to finish, then reload.`,
    );
  }

  /**
   * The alias of a party id, or null for a party the app does not know by alias.
   * @param {string} partyId
   * @returns {string | null}
   */
  alias(partyId) {
    for (const entry of this.units) {
      for (const [alias, id] of Object.entries(entry.parties)) if (id === partyId) return alias;
    }
    return null;
  }

  /**
   * A declared user's entry in app.json.
   * @param {string} userId
   * @param {string} [unit] Needed when more than one unit of the app seeds the user.
   * @returns {AppUser}
   */
  user(userId, unit) {
    const matches = this.users.filter((entry) => entry.id === userId && (unit === undefined || entry.unit === unit));
    const [first] = matches;
    if (first === undefined) {
      const declared = [...new Set(this.users.map((entry) => entry.id))];
      const on = unit === undefined ? "" : ` on ${unit}`;
      throw new SandtableError(
        `This app may not act as "${userId}"${on}. ${declared.length > 0 ? `It may act as ${list(declared)}.` : "It declares no users."} An app acts only as the users its entry in sandtable.json lists under "users", seeded on one of its units.`,
      );
    }
    if (matches.length > 1) {
      const units = matches.map((entry) => entry.unit);
      throw new SandtableError(`"${userId}" is seeded on ${list(units)}. Name the unit: sandtable.as("${userId}", "${units[0]}").`);
    }
    return first;
  }

  /**
   * A ledger client that acts as a declared user, on its unit.
   * @param {string} userId
   * @param {string} [unit] Needed when more than one unit of the app seeds the user.
   * @returns {LedgerClient}
   */
  as(userId, unit) {
    const user = this.user(userId, unit);
    const resolve = (/** @type {string} */ alias) => this.party(alias, user.unit);
    return new LedgerClient({
      http: this.#http,
      user: user.id,
      unit: user.unit,
      party: user.primaryParty === null ? null : resolve(user.primaryParty),
      actAs: user.actAs.map(resolve),
      readAs: user.readAs.map(resolve),
      commandPrefix: this.app.id,
    });
  }
}

/** Calls the JSON Ledger API of one unit as one user, through the gateway. */
export class LedgerClient {
  /** @type {Transport} */
  #http;
  /** @type {string} */
  #commandPrefix;

  /**
   * @param {{ http: Transport, user: string, unit: string, party: string | null, actAs: string[], readAs: string[], commandPrefix: string }} input
   */
  constructor(input) {
    this.#http = input.http;
    this.#commandPrefix = input.commandPrefix;
    /** The ledger user this client acts as. */
    this.user = input.user;
    /** The unit whose JSON Ledger API it calls. */
    this.unit = input.unit;
    /** The user's primary party id, or null. */
    this.party = input.party;
    /** The party ids the user may act as. */
    this.actAs = input.actAs;
    /** The party ids the user may only read as. */
    this.readAs = input.readAs;
  }

  /**
   * The unit's ledger end: the offset of its newest update, 0 for an empty ledger.
   * GET /v2/state/ledger-end -> { offset }.
   * @returns {Promise<number>}
   */
  async ledgerEnd() {
    const what = "GET /v2/state/ledger-end";
    const body = object(await this.get("/v2/state/ledger-end"), what);
    return body.offset === undefined ? 0 : integer(body.offset, `${what}: offset`);
  }

  /**
   * The active contracts the user's parties are stakeholders of, at the ledger end, every page.
   * POST /v2/state/active-contracts-page { activeAtOffset, eventFormat, maxPageSize, pageToken }
   *   -> { activeContracts: [{ contractEntry: { JsActiveContract: { createdEvent, synchronizerId } } }], nextPageToken }.
   * @param {{ templateIds?: string[], parties?: string[] }} [filter] Template ids by package name,
   *   such as `#my-example:Main:Note`, and party ids. Defaults to every template, and to every party
   *   the user may act or read as.
   * @returns {Promise<Contract[]>}
   */
  async activeContracts(filter = {}) {
    const parties = filter.parties ?? unique([...this.actAs, ...this.readAs]);
    if (parties.length === 0) throw this.#noParties("read");
    const templateIds = filter.templateIds ?? [];
    // TemplateFilter takes template ids by package name only (the JSON Ledger API reference).
    const filters =
      templateIds.length === 0
        ? WILDCARD
        : {
            cumulative: templateIds.map((templateId) => ({ identifierFilter: { TemplateFilter: { value: { templateId, includeCreatedEventBlob: false } } } })),
          };
    const eventFormat = { filtersByParty: Object.fromEntries(parties.map((party) => [party, filters])), verbose: false };
    const activeAtOffset = await this.ledgerEnd();
    const what = "POST /v2/state/active-contracts-page";
    /** @type {Contract[]} */
    const contracts = [];
    /** @type {string | null} */
    let pageToken = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      /** @type {Record<string, unknown>} */
      const request = { activeAtOffset, eventFormat, maxPageSize: PAGE_SIZE };
      if (pageToken !== null) request.pageToken = pageToken;
      const body = object(await this.post("/v2/state/active-contracts-page", request), what);
      for (const entry of array(body.activeContracts, `${what}: activeContracts`)) {
        const contract = contractFrom(entry, what);
        if (contract !== null) contracts.push(contract);
      }
      const next = typeof body.nextPageToken === "string" && body.nextPageToken !== "" ? body.nextPageToken : null;
      if (next === null) return contracts;
      if (next === pageToken) throw new SandtableError(`${what}: the next page token repeats the previous one.`);
      pageToken = next;
    }
    throw new SandtableError(`${what}: more than ${MAX_PAGES} pages.`);
  }

  /**
   * Creates a contract, acting as the user's primary party.
   * @param {string} templateId By package name, such as `#my-example:Main:Note`.
   * @param {Record<string, unknown>} createArguments The template's fields, as JSON.
   * @param {SubmitOptions} [options]
   * @returns {Promise<{ contractId: string, updateId: string, offset: number, transaction: Transaction }>}
   */
  async create(templateId, createArguments, options = {}) {
    const transaction = await this.submit([{ CreateCommand: { templateId, createArguments } }], options);
    const created = eventsOf(transaction, "CreatedEvent")[0];
    if (created === undefined) throw new SandtableError(`The transaction that created ${templateId} has no created event the acting parties see.`);
    return { contractId: string(created.contractId, "CreatedEvent: contractId"), updateId: transaction.updateId, offset: transaction.offset, transaction };
  }

  /**
   * Exercises a choice, acting as the user's primary party.
   * @param {string} templateId By package name, such as `#my-example:Main:Note`.
   * @param {string} contractId
   * @param {string} choice
   * @param {unknown} [choiceArgument] The choice's fields, as JSON. Defaults to {}.
   * @param {SubmitOptions} [options]
   * @returns {Promise<{ exerciseResult: unknown, updateId: string, offset: number, transaction: Transaction }>}
   */
  async exercise(templateId, contractId, choice, choiceArgument = {}, options = {}) {
    const transaction = await this.submit([{ ExerciseCommand: { templateId, contractId, choice, choiceArgument } }], options);
    const exercised = eventsOf(transaction, "ExercisedEvent").find((event) => event.contractId === contractId && event.choice === choice);
    return { exerciseResult: exercised?.exerciseResult ?? null, updateId: transaction.updateId, offset: transaction.offset, transaction };
  }

  /**
   * Submits commands as one transaction and waits for it. Each command is a JSON Ledger API
   * command: `{ CreateCommand: { templateId, createArguments } }` or
   * `{ ExerciseCommand: { templateId, contractId, choice, choiceArgument } }`.
   * POST /v2/commands/submit-and-wait-for-transaction { commands, transactionFormat } -> { transaction }.
   * @param {Record<string, unknown>[]} commands
   * @param {SubmitOptions} [options]
   * @returns {Promise<Transaction>}
   */
  async submit(commands, options = {}) {
    const actAs = options.actAs ?? this.#defaultActAs();
    const readAs = options.readAs ?? this.readAs;
    const commandId = options.commandId ?? `${this.#commandPrefix}-${randomId()}`;
    const request = {
      commands: { commands, commandId, actAs, readAs, userId: this.user },
      transactionFormat: {
        eventFormat: { filtersByParty: Object.fromEntries(actAs.map((party) => [party, WILDCARD])), verbose: false },
        transactionShape: LEDGER_EFFECTS,
      },
    };
    const what = "POST /v2/commands/submit-and-wait-for-transaction";
    const transaction = object(object(await this.post("/v2/commands/submit-and-wait-for-transaction", request), what).transaction, `${what}: transaction`);
    string(transaction.updateId, `${what}: transaction.updateId`);
    integer(transaction.offset, `${what}: transaction.offset`);
    array(transaction.events, `${what}: transaction.events`);
    return /** @type {Transaction} */ (transaction);
  }

  /**
   * GET a path of the JSON Ledger API, such as `/v2/users/alice-app/rights`. Answers the parsed JSON,
   * or the text when the answer is not JSON.
   * @param {string} path
   * @returns {Promise<unknown>}
   */
  get(path) {
    return this.request("GET", path);
  }

  /**
   * POST JSON to a path of the JSON Ledger API.
   * @param {string} path
   * @param {unknown} body
   * @returns {Promise<unknown>}
   */
  post(path, body) {
    return this.request("POST", path, body);
  }

  /**
   * Any method on a path of the JSON Ledger API. The path may carry a query string.
   * @param {"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} method
   * @param {string} path
   * @param {unknown} [body] Sent as JSON.
   * @returns {Promise<unknown>}
   */
  async request(method, path, body) {
    const relative = ledgerPath(path);
    const what = `${method} ${relative}`;
    const answer = await this.#http.send(method, `/sandtable/ledger/${encodeURIComponent(this.unit)}/${encodeURIComponent(this.user)}${relative}`, body, what);
    if (!answer.ok) throw ledgerError(answer, what, this.user, this.unit);
    if (answer.text.trim() === "") return null;
    const parsed = parse(answer.text);
    return parsed === undefined ? answer.text : parsed;
  }

  #defaultActAs() {
    if (this.party !== null) return [this.party];
    const [only] = this.actAs;
    if (only !== undefined && this.actAs.length === 1) return [only];
    if (this.actAs.length === 0) throw this.#noParties("act");
    throw new SandtableError(`${this.user} has no primary party and may act as ${this.actAs.length} parties. Pass the one to act as: { actAs: [partyId] }.`);
  }

  /** @param {"act" | "read"} how */
  #noParties(how) {
    const right = how === "act" ? "an actAs right" : "an actAs or readAs right";
    return new SandtableError(`${this.user} may not ${how} as any party on ${this.unit}. Give it ${right} in sandtable.json, under seed.users.`);
  }
}

/**
 * @typedef {object} Answer
 * @property {boolean} ok
 * @property {number} status
 * @property {string} text
 */

/**
 * @typedef {object} Transport
 * @property {(method: string, path: string, body: unknown, what: string) => Promise<Answer>} send
 */

/**
 * @param {ConnectOptions} options
 * @returns {Transport}
 */
function transport(options) {
  const base = (options.base ?? "").replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  /** @type {(input: string, init: RequestInit) => Promise<Response>} */
  const fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return {
    async send(method, path, body, what) {
      // A timer of its own rather than AbortSignal.timeout, whose timer does not keep Node running
      // while a script waits on a request.
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), timeoutMs);
      /** @type {RequestInit} */
      const init = { method, signal: timeout.signal };
      if (body !== undefined) {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify(body);
      }
      try {
        const response = await fetchFn(`${base}${path}`, init);
        return { ok: response.ok, status: response.status, text: await response.text() };
      } catch (error) {
        if (timeout.signal.aborted)
          throw new SandtableError(`${what}: no answer within ${duration(timeoutMs)}. Is the network up? Look at the Network screen in Sandtable.`, {
            code: "TIMEOUT",
          });
        throw new SandtableError(
          `${what}: could not reach Sandtable's app gateway (${describe(error)}). Is \`sandtable open\` still running? Start it again and reload this page.`,
          { code: "UNREACHABLE" },
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * @param {Answer} answer
 * @param {string} what
 */
function appJsonError(answer, what) {
  const refusal = gatewayRefusal(answer.text);
  if (refusal !== null) return new SandtableError(`${what}: ${refusal.message}`, { status: answer.status, code: refusal.code, details: refusal });
  return new SandtableError(`${what} answered ${answer.status}. ${NOT_THE_GATEWAY}`, { status: answer.status });
}

/**
 * Turns an error answer into a SandtableError that says what to do.
 * @param {Answer} answer
 * @param {string} what
 * @param {string} user
 * @param {string} unit
 */
function ledgerError(answer, what, user, unit) {
  const { status } = answer;
  const refusal = gatewayRefusal(answer.text);
  if (refusal !== null) return new SandtableError(`${what}: ${refusal.message}`, { status, code: refusal.code, details: refusal });
  const body = parse(answer.text);
  // The JSON Ledger API's errors: { code, cause, grpcCodeValue, context, ... }.
  if (isObject(body) && typeof body.code === "string" && typeof body.cause === "string") {
    const grpc = typeof body.grpcCodeValue === "number" ? body.grpcCodeValue : null;
    const hint = hintFor(status, body.code, grpc, user, unit);
    return new SandtableError(`${what} as ${user} on ${unit} answered ${status} ${body.code}: ${body.cause}${hint === "" ? "" : `. ${hint}`}`, {
      status,
      code: body.code,
      details: body,
    });
  }
  const text = answer.text.trim().slice(0, 300);
  const hint = unavailable(status) ? ` ${unavailableHint(unit)}` : status === 400 ? " The request does not have the shape the JSON Ledger API expects." : "";
  return new SandtableError(`${what} as ${user} on ${unit} answered ${status}${text === "" ? "" : `: ${text}`}.${hint}`, { status });
}

// gRPC status codes, as the JSON Ledger API's errors carry them in grpcCodeValue.
const GRPC = { NOT_FOUND: 5, PERMISSION_DENIED: 7, UNAVAILABLE: 14, UNAUTHENTICATED: 16 };

/**
 * @param {number} status
 * @param {string} code
 * @param {number | null} grpc
 * @param {string} user
 * @param {string} unit
 */
function hintFor(status, code, grpc, user, unit) {
  if (status === 401 || grpc === GRPC.UNAUTHENTICATED)
    return `${unit} did not accept ${user}'s token. The user may not exist there yet: Sandtable creates it when it seeds ${unit}. Look at the Network screen for the plan's progress.`;
  if (status === 403 || grpc === GRPC.PERMISSION_DENIED)
    return `${user} lacks a right this call needs, such as actAs or readAs for a party it names. Its rights come from seed.users in sandtable.json.`;
  if (code === "CONTRACT_NOT_FOUND") return "The contract was archived, or none of the parties this user reads as can see it. Read the active contracts again.";
  if (status === 404 || grpc === GRPC.NOT_FOUND)
    return `Something the call names does not exist on ${unit}: a contract, a party, or a template whose DAR is not uploaded there (seed.dars in sandtable.json).`;
  if (unavailable(status) || grpc === GRPC.UNAVAILABLE) return unavailableHint(unit);
  return "";
}

/** @param {number} status */
function unavailable(status) {
  return status === 502 || status === 503 || status === 504;
}

/** @param {string} unit */
function unavailableHint(unit) {
  return `${unit} cannot serve the request now. Is the network up? Look at the Network screen in Sandtable.`;
}

/**
 * The gateway's own refusal: { error: { code, message } }.
 * @param {string} text
 * @returns {{ code: string | null, message: string } | null}
 */
function gatewayRefusal(text) {
  const body = parse(text);
  if (!isObject(body) || !isObject(body.error) || typeof body.error.message !== "string") return null;
  return { code: typeof body.error.code === "string" ? body.error.code : null, message: body.error.message };
}

/**
 * Checks app.json's shape, so a gateway of another version fails here rather than later.
 * @param {unknown} body
 */
function readAppJson(body) {
  const where = "app.json";
  const root = object(body, where);
  const version = root.version;
  if (version !== APP_JSON_VERSION) {
    throw new SandtableError(
      `app.json is version ${JSON.stringify(version)}, and this sandtable.js reads version ${APP_JSON_VERSION}. Copy sandtable.js from examples/template/ui of the Sandtable you run.`,
    );
  }
  const app = object(root.app, `${where}: app`);
  const id = string(app.id, `${where}: app.id`);
  const units = array(root.units, `${where}: units`).map((entry, index) => {
    const unit = object(entry, `${where}: units[${index}]`);
    const parties = object(unit.parties, `${where}: units[${index}].parties`);
    /** @type {Record<string, string>} */
    const byAlias = {};
    for (const [alias, party] of Object.entries(parties)) byAlias[alias] = string(party, `${where}: units[${index}].parties.${alias}`);
    return { id: string(unit.id, `${where}: units[${index}].id`), parties: byAlias };
  });
  const users = array(root.users, `${where}: users`).map((entry, index) => {
    const at = `${where}: users[${index}]`;
    const user = object(entry, at);
    const primary = user.primaryParty;
    return {
      id: string(user.id, `${at}.id`),
      unit: string(user.unit, `${at}.unit`),
      primaryParty: primary === null || primary === undefined ? null : string(primary, `${at}.primaryParty`),
      actAs: strings(user.actAs, `${at}.actAs`),
      readAs: strings(user.readAs, `${at}.readAs`),
    };
  });
  return {
    version: APP_JSON_VERSION,
    app: { id, title: typeof app.title === "string" && app.title !== "" ? app.title : id },
    network: string(root.network, `${where}: network`),
    units,
    users,
  };
}

/**
 * One entry of an active-contracts page. Null for entries that are not active contracts, such as
 * incomplete reassignments, which are not asked for.
 * @param {unknown} entry
 * @param {string} what
 * @returns {Contract | null}
 */
function contractFrom(entry, what) {
  const contractEntry = object(entry, what).contractEntry;
  if (!isObject(contractEntry) || !isObject(contractEntry.JsActiveContract)) return null;
  const active = contractEntry.JsActiveContract;
  const created = object(active.createdEvent, `${what}: createdEvent`);
  const templateId = string(created.templateId, `${what}: templateId`);
  return {
    contractId: string(created.contractId, `${what}: contractId`),
    templateId,
    template: templateId.split(":").slice(1).join(":"),
    packageName: typeof created.packageName === "string" ? created.packageName : null,
    payload: object(created.createArgument, `${what}: createArgument`),
    signatories: strings(created.signatories, `${what}: signatories`),
    observers: strings(created.observers, `${what}: observers`),
    createdAt: typeof created.createdAt === "string" ? created.createdAt : null,
    offset: created.offset === undefined ? null : integer(created.offset, `${what}: offset`),
    synchronizerId: string(active.synchronizerId, `${what}: synchronizerId`),
  };
}

/**
 * The events of one kind in a transaction, in node order.
 * @param {Transaction} transaction
 * @param {"CreatedEvent" | "ExercisedEvent" | "ArchivedEvent"} kind
 * @returns {Record<string, unknown>[]}
 */
function eventsOf(transaction, kind) {
  return transaction.events
    .map((event) => (isObject(event) ? event[kind] : undefined))
    .filter(isObject)
    .sort((a, b) => Number(a.nodeId ?? 0) - Number(b.nodeId ?? 0));
}

/**
 * A path relative to the JSON Ledger API, starting with "/".
 * @param {string} path
 */
function ledgerPath(path) {
  if (typeof path !== "string" || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.split(/[?#]/)[0]?.split("/").includes("..")) {
    throw new SandtableError(`"${String(path)}" is not a path of the JSON Ledger API. Give one such as /v2/state/ledger-end.`);
  }
  return path.startsWith("/") ? path : `/${path}`;
}

function randomId() {
  const crypto = globalThis.crypto;
  if (crypto !== undefined && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * @param {string} text
 * @returns {unknown} The parsed JSON, or undefined when the text is not JSON.
 */
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {Record<string, unknown>}
 */
function object(value, where) {
  if (!isObject(value)) throw shapeError(where, "an object");
  return value;
}

/**
 * A list the JSON Ledger API may leave out when it is empty.
 * @param {unknown} value
 * @param {string} where
 * @returns {unknown[]}
 */
function array(value, where) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw shapeError(where, "a list");
  return value;
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {string}
 */
function string(value, where) {
  if (typeof value !== "string") throw shapeError(where, "a string");
  return value;
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {string[]}
 */
function strings(value, where) {
  return array(value, where).map((entry) => string(entry, where));
}

/**
 * int64 values arrive as JSON numbers; a numeric string is accepted too.
 * @param {unknown} value
 * @param {string} where
 * @returns {number}
 */
function integer(value, where) {
  const number = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number)) throw shapeError(where, "an integer");
  return number;
}

/**
 * @param {string} where
 * @param {string} expected
 */
function shapeError(where, expected) {
  return new SandtableError(
    `${where}: expected ${expected}. The answer does not have the shape this sandtable.js knows; copy sandtable.js from the Sandtable you run.`,
    {
      code: "PROTOCOL",
    },
  );
}

/** @param {string[]} values */
function unique(values) {
  return [...new Set(values)];
}

/** @param {string[]} values */
function list(values) {
  return values.length === 0 ? "none" : values.join(", ");
}

/** @param {number} ms */
function duration(ms) {
  return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}

/** @param {unknown} error */
function describe(error) {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}
