// The wallet: its accounts, the dApps connected to it, what waits for the person's approval, and the
// transactions it ran. It answers the dApp API's methods for the JSON-RPC endpoint (rpc.ts), the
// approval page (endpoint.ts), and Sandtable's routes (module.ts). Everything lives in memory and ends
// when Sandtable stops: a dApp connects again after a restart, and nothing approved outlives it.
//
// How CIP-103's asynchronous dApp API is met, as the dApp SDK's remote adapter uses it (canton-network/
// wallet 69b01e5: sdk/dapp-sdk/src/sdk-controller.ts, adapter/remote-adapter.ts, and
// core/provider-dapp/src/DappAsyncProvider.ts):
//
// - connect answers `{ isConnected: false, userUrl }`. The SDK opens userUrl in its popup and waits
//   for a statusChanged whose connection is connected. userUrl is the approval page, which waits for
//   the person to approve the connection on the Wallet screen, then posts
//   `{ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token, sessionId }` to the dApp's window. The SDK takes
//   the token as its session token, opens the event stream, asks `status`, and emits statusChanged
//   from the answer, which completes connect. The session token is the wallet's own, never a ledger
//   token: Sandtable's ledger tokens never leave it.
// - prepareExecute answers `{ userUrl }` and emits txChanged `pending` at once (CIP-103: no later than
//   the prepare phase). Approving submits the commands as the account's user and emits `executed`
//   with the update id and completion offset; the node's refusal, a rejection, or no decision in time
//   emits `failed` with a CIP-103 error code. The SDK's prepareExecuteAndWait waits for those.
// - Events reach a dApp on its session's event stream. Events sent while no stream is open wait in
//   the session, so the `connected` event the approval sends arrives once the dApp opens its stream.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ENDPOINT_NAMES, type NetworkSnapshot, type NetworkSpec, type ServerContext } from "@sandtable/model";
import { APPROVE_PAGE_PATH, DAPP_API_VERSION, PROVIDER_ID, RPC_PATH, SIGNING_PROVIDER_ID, networkIdOf } from "../shared/protocol.ts";
import { WALLET_TOPICS } from "../shared/routes.ts";
import {
  REQUEST_TTL_MS,
  TRANSACTIONS_KEPT,
  type AccountRef,
  type ApproveBody,
  type ConnectedDapp,
  type DappSettings,
  type PendingRequest,
  type WalletAccount,
  type WalletEndpoint,
  type WalletStatus,
  type WalletTransaction,
} from "../shared/types.ts";
import {
  namespaceOf,
  summarize,
  type Account,
  type ConnectResult,
  type LedgerApiParams,
  type PrepareExecuteParams,
  type StatusEvent,
  type TxChangedEvent,
} from "./cip103.ts";
import { RPC_CODES, RpcError, notConnected } from "./errors.ts";
import { LedgerError, fetchLedger, ledgerApiError, ledgerRequest, type LedgerClient } from "./ledger.ts";

// Who sent a dApp API request: the page's origin, and the session token it presented.
export interface Caller {
  origin: string | null;
  token: string | null;
}

// One open event stream of a session.
export interface EventSink {
  // `args` is the event's arguments, sent as the JSON array the SDK spreads into its listeners.
  send(event: string, args: unknown[]): void;
  close(): void;
}

// What the approval page is told about its ticket.
export type TicketAnswer =
  | { kind: "unknown"; message: string }
  | {
      kind: "connect";
      state: "waiting" | "approved" | "rejected" | "expired";
      origin: string | null;
      // Once, after approval: the session token for the dApp's window, and the session's id.
      token?: string;
      sessionId?: string;
      // Whether the token was handed over before, so this page has nothing to pass on.
      handedOver: boolean;
    }
  | {
      kind: "transaction";
      state: WalletTransaction["state"];
      origin: string | null;
      account: AccountRef;
      commands: WalletTransaction["commands"];
      updateId: string | null;
      error: { code: number; message: string } | null;
    };

// Why a route about a request or a dApp is refused.
export class WalletError extends Error {
  readonly kind: "not-found" | "decided" | "invalid";
  constructor(kind: "not-found" | "decided" | "invalid", message: string) {
    super(message);
    this.name = "WalletError";
    this.kind = kind;
  }
}

export interface WalletOptions {
  now?: () => Date;
  ledger?: LedgerClient;
  // How long a request waits for the person.
  ttlMs?: number;
  // How long an approved connection waits for the approval page to hand it to the dApp.
  handoverMs?: number;
  // How often expired requests are swept.
  sweepMs?: number;
  // How long the approval page's long poll waits for a change.
  pollMs?: number;
}

// At most this many requests wait for the person at once, of each kind.
const WAITING_LIMIT = 20;
// Events kept for a session while it has no stream open.
const BUFFER_LIMIT = 100;

interface Session {
  id: string;
  tokenHash: string;
  origin: string | null;
  primary: string;
  connectedAt: Date;
  pickedUp: boolean;
  streams: Set<EventSink>;
  buffer: { event: string; args: unknown[] }[];
}

interface ConnectRequest {
  id: string;
  ticketHash: string;
  origin: string | null;
  createdAt: Date;
  expiresAt: Date;
  state: "waiting" | "approved" | "rejected" | "expired";
  sessionId: string | null;
  // The session token, held from approval until the approval page hands it over, or the handover
  // time passes.
  token: string | null;
  handedOver: boolean;
  decidedAt: Date | null;
}

interface Transaction {
  record: WalletTransaction;
  ticketHash: string;
  sessionId: string;
  expiresAt: Date;
  // JsCommands for /v2/commands/submit-and-wait.
  body: Record<string, unknown>;
  readAs: string[];
  disclosedContracts: number;
  synchronizerId: string | null;
}

function hashOf(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

// Session tokens start with this, so a leaked one is recognizable as the wallet's.
export const SESSION_TOKEN_PREFIX = "stw_";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function originText(origin: string | null): string {
  return origin ?? "a client without an origin";
}

function sameAccounts(a: readonly WalletAccount[], b: readonly WalletAccount[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class WalletService {
  readonly #ctx: ServerContext;
  readonly #now: () => Date;
  readonly #ledger: LedgerClient;
  readonly #ttlMs: number;
  readonly #handoverMs: number;
  readonly #sweepMs: number;
  readonly #pollMs: number;
  readonly #stopping = new AbortController();

  #network = "";
  #accounts: WalletAccount[] = [];
  #accountsProblem: string | null = null;
  #accountsRead = false;
  #snapshot: NetworkSnapshot | null = null;
  #endpoint: WalletEndpoint = { state: "starting", url: null, port: null, problem: null };

  readonly #sessions = new Map<string, Session>();
  readonly #sessionsByHash = new Map<string, Session>();
  readonly #connects = new Map<string, ConnectRequest>();
  #transactions: Transaction[] = [];
  readonly #tickets = new Map<string, { kind: "connect" | "transaction"; id: string }>();
  // Origins whose transactions run without asking. "" stands for clients without an origin.
  readonly #autoApprove = new Set<string>();
  readonly #tokens = new Map<string, string>();
  readonly #waiters = new Set<() => void>();
  #publishing = false;

  constructor(ctx: ServerContext, options: WalletOptions = {}) {
    this.#ctx = ctx;
    this.#now = options.now ?? (() => new Date());
    this.#ledger = options.ledger ?? fetchLedger;
    this.#ttlMs = options.ttlMs ?? REQUEST_TTL_MS;
    this.#handoverMs = options.handoverMs ?? 2 * 60 * 1000;
    this.#sweepMs = options.sweepMs ?? 5_000;
    this.#pollMs = options.pollMs ?? 25_000;
  }

  // ---------------------------------------------------------------------------------------------
  // Following the network

  // Reads the accounts again: each seed user with a primary party, with the party id the env resolved.
  async refresh(): Promise<void> {
    let spec: NetworkSpec;
    try {
      spec = await this.#ctx.network.spec();
    } catch (error) {
      this.#setAccountsProblem(`the spec cannot be read: ${messageOf(error)}`);
      return;
    }
    this.#network = spec.name;
    let parties: Record<string, Record<string, string>>;
    try {
      const env = await this.#ctx.network.env();
      parties = Object.fromEntries(env.units.map((unit) => [unit.id, unit.parties]));
    } catch (error) {
      this.#setAccountsProblem(`the parties' ids cannot be read: ${messageOf(error)}`);
      return;
    }
    const accounts: WalletAccount[] = spec.seed.users
      .filter((user) => user.primaryParty !== undefined)
      .map((user) => ({ alias: user.primaryParty ?? "", unit: user.on, user: user.id, partyId: parties[user.on]?.[user.primaryParty ?? ""] ?? null }));
    const changed = !sameAccounts(accounts, this.#accounts);
    this.#accounts = accounts;
    this.#accountsRead = true;
    const hadProblem = this.#accountsProblem !== null;
    this.#accountsProblem = null;
    if (changed) for (const session of this.#sessions.values()) this.#emit(session, "accountsChanged", this.#accountsFor(session));
    if (changed || hadProblem) this.#changed();
  }

  #setAccountsProblem(problem: string): void {
    if (this.#accountsProblem === problem) return;
    this.#accountsProblem = problem;
    this.#ctx.log(`wallet: the accounts are not known now, so the last ones read are kept: ${problem}`);
    this.#changed();
  }

  // Follows the network and sweeps expired requests until the signal aborts. Returns once following
  // has started.
  async follow(signal: AbortSignal): Promise<void> {
    const unsubscribe = this.#ctx.network.subscribe((snapshot) => {
      this.#snapshot = snapshot;
      void this.refresh();
    });
    const sweep = setInterval(() => this.sweep(), this.#sweepMs);
    const stop = (): void => {
      unsubscribe();
      clearInterval(sweep);
      this.#stopping.abort(new Error("Sandtable is stopping"));
      for (const session of this.#sessions.values()) for (const stream of session.streams) stream.close();
      for (const wake of this.#waiters) wake();
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      this.#snapshot = await this.#ctx.network.snapshot();
    } catch (error) {
      this.#ctx.log(`wallet: the network's status is not known yet: ${messageOf(error)}`);
    }
    await this.refresh();
  }

  setEndpoint(endpoint: WalletEndpoint): void {
    this.#endpoint = endpoint;
    this.#changed();
  }

  get endpoint(): WalletEndpoint {
    return this.#endpoint;
  }

  // ---------------------------------------------------------------------------------------------
  // What Sandtable's UI and CLI read. No token, no ticket.

  async walletStatus(): Promise<WalletStatus> {
    if (!this.#accountsRead) await this.refresh();
    return this.snapshot();
  }

  snapshot(): WalletStatus {
    this.sweep();
    const requests: PendingRequest[] = [
      ...[...this.#connects.values()]
        .filter((request) => request.state === "waiting")
        .map((request): PendingRequest => ({
          kind: "connect",
          id: request.id,
          origin: request.origin,
          createdAt: request.createdAt.toISOString(),
          expiresAt: request.expiresAt.toISOString(),
        })),
      ...this.#transactions
        .filter((tx) => tx.record.state === "waiting")
        .map((tx): PendingRequest => ({
          kind: "transaction",
          id: tx.record.id,
          origin: tx.record.origin,
          createdAt: tx.record.createdAt,
          expiresAt: tx.expiresAt.toISOString(),
          dapp: tx.sessionId,
          commandId: tx.record.commandId,
          account: { ...tx.record.account },
          actAs: [...tx.record.actAs],
          readAs: [...tx.readAs],
          commands: tx.record.commands.map((command) => ({ ...command })),
          disclosedContracts: tx.disclosedContracts,
          synchronizerId: tx.synchronizerId,
        })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const dapps: ConnectedDapp[] = [...this.#sessions.values()].map((session) => ({
      id: session.id,
      origin: session.origin,
      connectedAt: session.connectedAt.toISOString(),
      primary: session.primary,
      autoApprove: this.#autoApprove.has(session.origin ?? ""),
      pickedUp: session.pickedUp,
      streams: session.streams.size,
    }));
    return {
      network: this.#network,
      networkId: networkIdOf(this.#network),
      endpoint: { ...this.#endpoint },
      accounts: this.#accounts.map((account) => ({ ...account })),
      accountsProblem: this.#accountsProblem,
      dapps,
      requests,
      transactions: this.#transactions.map((tx) => structuredClone(tx.record)),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // The dApp API

  // The session a caller's token names, bound to the origin it connected from.
  #sessionOf(caller: Caller): Session | null {
    if (caller.token === null || caller.token === "") return null;
    const session = this.#sessionsByHash.get(hashOf(caller.token));
    if (session === undefined || session.origin !== caller.origin) return null;
    if (!session.pickedUp) {
      session.pickedUp = true;
      this.#changed();
    }
    return session;
  }

  #requireSession(caller: Caller): Session {
    const session = this.#sessionOf(caller);
    if (session === null) throw notConnected();
    return session;
  }

  // Whether a validator that hosts an account runs, as the network's last snapshot says.
  #networkConnection(): Pick<ConnectResult, "isNetworkConnected" | "networkReason"> {
    if (this.#snapshot === null) return { isNetworkConnected: false, networkReason: "Sandtable does not know the network's status yet" };
    const units = new Set(this.#accounts.map((account) => account.unit));
    const running = this.#snapshot.units.filter((unit) => units.has(unit.id) && (unit.status === "running" || unit.status === "degraded"));
    if (running.length > 0) return { isNetworkConnected: true };
    if (units.size === 0) return { isNetworkConnected: false, networkReason: "The spec seeds no user with a primary party, so the wallet has no account" };
    return { isNetworkConnected: false, networkReason: `No validator that hosts an account runs: ${[...units].join(", ")}. Bring the network up in Sandtable` };
  }

  #userUrl(ticket: string): string {
    const port = this.#endpoint.port;
    return `http://127.0.0.1:${port ?? 0}${APPROVE_PAGE_PATH}#${ticket}`;
  }

  #provider(): StatusEvent["provider"] {
    const port = this.#endpoint.port;
    return {
      id: PROVIDER_ID,
      version: DAPP_API_VERSION,
      providerType: "remote",
      ...(port === null ? {} : { url: `http://127.0.0.1:${port}${RPC_PATH}`, userUrl: `http://127.0.0.1:${port}/` }),
    };
  }

  #newTicket(kind: "connect" | "transaction", id: string): { ticket: string; hash: string } {
    const ticket = randomBytes(24).toString("base64url");
    const hash = hashOf(ticket);
    this.#tickets.set(hash, { kind, id });
    return { ticket, hash };
  }

  connect(caller: Caller): ConnectResult {
    this.sweep();
    const network = this.#networkConnection();
    const now = this.#now();
    const session = this.#sessionOf(caller);
    const id = randomBytes(8).toString("hex");
    if (session !== null && caller.token !== null) {
      // Connected already. The dApp SDK still opens userUrl and waits for statusChanged, so the page
      // gets a ticket that is approved from the start and hands the same token back.
      const { ticket, hash } = this.#newTicket("connect", id);
      this.#connects.set(id, {
        id,
        ticketHash: hash,
        origin: caller.origin,
        createdAt: now,
        expiresAt: new Date(now.getTime() + this.#ttlMs),
        state: "approved",
        sessionId: session.id,
        token: caller.token,
        handedOver: false,
        decidedAt: now,
      });
      this.#emit(session, "statusChanged", this.#statusEvent(session));
      return { isConnected: true, reason: "Connected", ...network, userUrl: this.#userUrl(ticket) };
    }
    const waiting = [...this.#connects.values()].filter((request) => request.state === "waiting").length;
    if (waiting >= WAITING_LIMIT)
      throw new RpcError(RPC_CODES.limitExceeded, `${WAITING_LIMIT} connections already wait for approval in Sandtable's Wallet screen. Decide those first`);
    const { ticket, hash } = this.#newTicket("connect", id);
    this.#connects.set(id, {
      id,
      ticketHash: hash,
      origin: caller.origin,
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.#ttlMs),
      state: "waiting",
      sessionId: null,
      token: null,
      handedOver: false,
      decidedAt: null,
    });
    this.#ctx.log(`wallet: ${originText(caller.origin)} asks to connect; it waits for your approval on the Wallet screen`);
    this.#changed();
    return {
      isConnected: false,
      reason: "Waiting for you to approve the connection in Sandtable's Wallet screen",
      ...network,
      userUrl: this.#userUrl(ticket),
    };
  }

  isConnected(caller: Caller): ConnectResult {
    const network = this.#networkConnection();
    if (this.#sessionOf(caller) !== null) return { isConnected: true, reason: "Connected", ...network };
    return { isConnected: false, reason: "Not connected: call connect", ...network };
  }

  #statusEvent(session: Session | null, token: string | null = null): StatusEvent {
    const network = this.#networkConnection();
    if (session === null) return { provider: this.#provider(), connection: { isConnected: false, reason: "Not connected: call connect", ...network } };
    const primary = this.#accounts.find((account) => account.partyId === session.primary);
    return {
      provider: this.#provider(),
      connection: { isConnected: true, reason: "Connected", ...network },
      network: { networkId: networkIdOf(this.#network) },
      // The session is the dApp's own token, echoed to the caller that presented it: the SDK keeps it
      // from statusChanged to restore the session after a reload. Events carry none.
      ...(token === null ? {} : { session: { accessToken: token, userId: primary?.user ?? session.primary } }),
    };
  }

  status(caller: Caller): StatusEvent {
    const session = this.#sessionOf(caller);
    return this.#statusEvent(session, session === null ? null : caller.token);
  }

  disconnect(caller: Caller): null {
    const session = this.#sessionOf(caller);
    if (session !== null) this.#endSession(session, "Disconnected by the dApp");
    return null;
  }

  activeNetwork(caller: Caller): { networkId: string } {
    this.#requireSession(caller);
    return { networkId: networkIdOf(this.#network) };
  }

  #accountsFor(session: Session): Account[] {
    const networkId = networkIdOf(this.#network);
    return this.#accounts
      .filter((account): account is WalletAccount & { partyId: string } => account.partyId !== null)
      .map((account) => ({
        primary: account.partyId === session.primary,
        partyId: account.partyId,
        status: "allocated",
        hint: account.alias,
        publicKey: namespaceOf(account.partyId),
        namespace: namespaceOf(account.partyId),
        networkId,
        signingProviderId: SIGNING_PROVIDER_ID,
      }));
  }

  listAccounts(caller: Caller): Account[] {
    return this.#accountsFor(this.#requireSession(caller));
  }

  primaryAccount(caller: Caller): Account {
    const session = this.#requireSession(caller);
    const account = this.#accountsFor(session).find((candidate) => candidate.primary);
    if (account === undefined)
      throw new RpcError(
        RPC_CODES.resourceNotFound,
        `The primary account ${session.primary} is no longer one of the wallet's accounts. Pick another on the Wallet screen`,
      );
    return account;
  }

  prepareExecute(caller: Caller, params: PrepareExecuteParams): { userUrl: string } {
    const session = this.#requireSession(caller);
    this.sweep();
    const actAs = params.actAs !== undefined && params.actAs.length > 0 ? [...params.actAs] : [session.primary];
    const foreign = actAs.filter((party) => !this.#accounts.some((account) => account.partyId === party));
    if (foreign.length > 0)
      throw new RpcError(
        RPC_CODES.unauthorized,
        `prepareExecute acts only as the wallet's accounts, the parties the spec seeds with a primary party. Not one: ${foreign.join(", ")}`,
      );
    const account = this.#accounts.find((candidate) => candidate.partyId === actAs[0]);
    if (account === undefined || account.partyId === null) throw new RpcError(RPC_CODES.unauthorized, `No account acts as ${actAs[0]}`);
    const waiting = this.#transactions.filter((tx) => tx.record.state === "waiting").length;
    if (waiting >= WAITING_LIMIT)
      throw new RpcError(RPC_CODES.limitExceeded, `${WAITING_LIMIT} transactions already wait for approval in Sandtable's Wallet screen. Decide those first`);
    const commandId = params.commandId ?? randomUUID();
    const now = this.#now();
    const id = randomBytes(8).toString("hex");
    const { ticket, hash } = this.#newTicket("transaction", id);
    const ref: AccountRef = { alias: account.alias, unit: account.unit, user: account.user, partyId: account.partyId };
    const body: Record<string, unknown> = {
      commands: params.commands,
      commandId,
      actAs,
      userId: account.user,
      ...(params.readAs === undefined ? {} : { readAs: params.readAs }),
      ...(params.disclosedContracts === undefined ? {} : { disclosedContracts: params.disclosedContracts }),
      ...(params.synchronizerId === undefined ? {} : { synchronizerId: params.synchronizerId }),
      ...(params.packageIdSelectionPreference === undefined ? {} : { packageIdSelectionPreference: params.packageIdSelectionPreference }),
    };
    const autoApproved = this.#autoApprove.has(session.origin ?? "");
    const tx: Transaction = {
      record: {
        id,
        dapp: session.id,
        origin: session.origin,
        commandId,
        account: ref,
        actAs,
        commands: summarize(params.commands),
        state: "waiting",
        autoApproved,
        createdAt: now.toISOString(),
        finishedAt: null,
        updateId: null,
        completionOffset: null,
        error: null,
      },
      ticketHash: hash,
      sessionId: session.id,
      expiresAt: new Date(now.getTime() + this.#ttlMs),
      body,
      readAs: params.readAs ?? [],
      disclosedContracts: params.disclosedContracts?.length ?? 0,
      synchronizerId: params.synchronizerId ?? null,
    };
    this.#transactions.unshift(tx);
    this.#trimTransactions();
    this.#emit(session, "txChanged", { status: "pending", commandId } satisfies TxChangedEvent);
    if (autoApproved) {
      this.#ctx.log(`wallet: ${originText(session.origin)} sent transaction ${commandId}; it runs without asking, as auto-approve is on for it`);
      this.#execute(tx);
    } else {
      this.#ctx.log(`wallet: ${originText(session.origin)} sent transaction ${commandId} as ${account.user} on ${account.unit}; it waits for your approval`);
      this.#changed();
    }
    return { userUrl: this.#userUrl(ticket) };
  }

  async ledgerApi(caller: Caller, params: LedgerApiParams, signal: AbortSignal): Promise<unknown> {
    const session = this.#requireSession(caller);
    const request = ledgerRequest(params);
    const account = this.#accounts.find((candidate) => candidate.partyId === session.primary);
    if (account === undefined)
      throw new RpcError(
        RPC_CODES.resourceNotFound,
        `The primary account ${session.primary} is no longer one of the wallet's accounts. Pick another on the Wallet screen`,
      );
    try {
      const base = this.#ledgerBase(account.unit);
      const token = await this.#token(account.unit, account.user);
      return await this.#ledger.call(base, token, request, AbortSignal.any([signal, this.#stopping.signal]));
    } catch (error) {
      if (error instanceof LedgerError) throw ledgerApiError(error);
      throw error;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Event streams

  // Adds a stream to the caller's session, and sends it the events that waited for one.
  attach(caller: Caller, sink: EventSink): () => void {
    const session = this.#requireSession(caller);
    session.streams.add(sink);
    const waiting = session.buffer.splice(0);
    for (const item of waiting) sink.send(item.event, item.args);
    this.#changed();
    return () => {
      if (session.streams.delete(sink)) this.#changed();
    };
  }

  #emit(session: Session, event: string, payload: unknown): void {
    const args = [payload];
    if (session.streams.size === 0) {
      session.buffer.push({ event, args });
      if (session.buffer.length > BUFFER_LIMIT) session.buffer.shift();
      return;
    }
    for (const stream of session.streams) stream.send(event, args);
  }

  #endSession(session: Session, reason: string): void {
    const event: StatusEvent = { provider: this.#provider(), connection: { isConnected: false, reason, ...this.#networkConnection() } };
    for (const stream of session.streams) {
      stream.send("statusChanged", [event]);
      stream.close();
    }
    session.streams.clear();
    this.#sessions.delete(session.id);
    this.#sessionsByHash.delete(session.tokenHash);
    for (const tx of this.#transactions) {
      if (tx.sessionId !== session.id || tx.record.state !== "waiting") continue;
      this.#finish(tx, "rejected", { code: RPC_CODES.disconnected, message: `Not run: the dApp's connection ended (${reason})`, nodeCode: null });
    }
    this.#ctx.log(`wallet: ${originText(session.origin)} is disconnected: ${reason}`);
    this.#changed();
  }

  // ---------------------------------------------------------------------------------------------
  // The person's decisions, through routes for the session only

  approve(id: string, body: ApproveBody): WalletStatus {
    this.sweep();
    const connect = this.#connects.get(id);
    if (connect !== undefined) {
      if (connect.state !== "waiting") throw new WalletError("decided", `The connection request ${id} is ${connect.state} already`);
      const allocated = this.#accounts.filter((account) => account.partyId !== null);
      const primary = body.primary ?? allocated[0]?.partyId ?? null;
      if (primary === null)
        throw new WalletError(
          "invalid",
          "The wallet has no account to connect yet: it needs a seed user with a primary party whose party the network has allocated. Bring the network up first",
        );
      if (!allocated.some((account) => account.partyId === primary)) throw new WalletError("invalid", `${primary} is not one of the wallet's accounts`);
      const token = `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const session: Session = {
        id: randomBytes(8).toString("hex"),
        tokenHash: hashOf(token),
        origin: connect.origin,
        primary,
        connectedAt: this.#now(),
        pickedUp: false,
        streams: new Set(),
        buffer: [],
      };
      this.#sessions.set(session.id, session);
      this.#sessionsByHash.set(session.tokenHash, session);
      connect.state = "approved";
      connect.sessionId = session.id;
      connect.token = token;
      connect.decidedAt = this.#now();
      const event = this.#statusEvent(session);
      this.#emit(session, "connected", event);
      this.#emit(session, "statusChanged", event);
      this.#ctx.log(`wallet: you approved the connection of ${originText(connect.origin)}, with ${primary} as its primary account`);
      this.#changed();
      return this.snapshot();
    }
    const tx = this.#transactions.find((candidate) => candidate.record.id === id);
    if (tx === undefined) throw new WalletError("not-found", `No request ${id} waits: it was decided, expired, or Sandtable restarted since`);
    if (tx.record.state !== "waiting") throw new WalletError("decided", `The transaction ${tx.record.commandId} is ${tx.record.state} already`);
    this.#ctx.log(`wallet: you approved transaction ${tx.record.commandId} of ${originText(tx.record.origin)}`);
    this.#execute(tx);
    return this.snapshot();
  }

  reject(id: string): WalletStatus {
    this.sweep();
    const connect = this.#connects.get(id);
    if (connect !== undefined) {
      if (connect.state !== "waiting") throw new WalletError("decided", `The connection request ${id} is ${connect.state} already`);
      connect.state = "rejected";
      connect.decidedAt = this.#now();
      this.#ctx.log(`wallet: you rejected the connection of ${originText(connect.origin)}`);
      this.#changed();
      return this.snapshot();
    }
    const tx = this.#transactions.find((candidate) => candidate.record.id === id);
    if (tx === undefined) throw new WalletError("not-found", `No request ${id} waits: it was decided, expired, or Sandtable restarted since`);
    if (tx.record.state !== "waiting") throw new WalletError("decided", `The transaction ${tx.record.commandId} is ${tx.record.state} already`);
    this.#finish(tx, "rejected", { code: RPC_CODES.userRejected, message: "Rejected in Sandtable's Wallet screen", nodeCode: null });
    this.#ctx.log(`wallet: you rejected transaction ${tx.record.commandId} of ${originText(tx.record.origin)}`);
    return this.snapshot();
  }

  settings(id: string, settings: DappSettings): WalletStatus {
    const session = this.#sessions.get(id);
    if (session === undefined) throw new WalletError("not-found", `No dApp ${id} is connected`);
    if (settings.primary !== undefined && settings.primary !== session.primary) {
      if (!this.#accounts.some((account) => account.partyId === settings.primary))
        throw new WalletError("invalid", `${settings.primary} is not one of the wallet's accounts`);
      session.primary = settings.primary;
      this.#emit(session, "accountsChanged", this.#accountsFor(session));
      this.#ctx.log(`wallet: ${originText(session.origin)} now acts as ${settings.primary} by default`);
    }
    if (settings.autoApprove !== undefined) {
      const key = session.origin ?? "";
      const was = this.#autoApprove.has(key);
      if (settings.autoApprove) this.#autoApprove.add(key);
      else this.#autoApprove.delete(key);
      if (was !== settings.autoApprove)
        this.#ctx.log(
          settings.autoApprove
            ? `wallet: transactions from ${originText(session.origin)} now run without asking, until Sandtable stops`
            : `wallet: transactions from ${originText(session.origin)} wait for your approval again`,
        );
    }
    this.#changed();
    return this.snapshot();
  }

  disconnectDapp(id: string): WalletStatus {
    const session = this.#sessions.get(id);
    if (session === undefined) throw new WalletError("not-found", `No dApp ${id} is connected`);
    this.#endSession(session, "Disconnected in Sandtable's Wallet screen");
    return this.snapshot();
  }

  // ---------------------------------------------------------------------------------------------
  // Running a transaction

  #ledgerBase(unit: string): string {
    const known = this.#snapshot?.units.find((candidate) => candidate.id === unit);
    if (known === undefined || known.instanceId === null) throw new LedgerError("unreachable", `${unit} has not been created yet. Bring the network up`);
    if (known.intent === "stopped") throw new LedgerError("unreachable", `${unit} is parked. Bring it back from Sandtable's Network screen`);
    const json = known.endpoints.find((endpoint) => endpoint.name === ENDPOINT_NAMES.jsonApi);
    if (json === undefined) throw new LedgerError("unreachable", `${unit} publishes no JSON Ledger API`);
    return json.address;
  }

  async #token(unit: string, user: string): Promise<string> {
    const key = `${unit}\n${user}`;
    const known = this.#tokens.get(key);
    if (known !== undefined) return known;
    let minted: string;
    try {
      minted = (await this.#ctx.network.token({ unit, user })).token;
    } catch (error) {
      throw new LedgerError("unreachable", `no token for ${user} on ${unit}: ${messageOf(error)}`);
    }
    this.#tokens.set(key, minted);
    return minted;
  }

  #execute(tx: Transaction): void {
    tx.record.state = "submitting";
    this.#changed();
    void (async () => {
      const { unit, user } = tx.record.account;
      try {
        const base = this.#ledgerBase(unit);
        const token = await this.#token(unit, user);
        const outcome = await this.#ledger.submitAndWait(base, token, tx.body, this.#stopping.signal);
        tx.record.updateId = outcome.updateId;
        tx.record.completionOffset = outcome.completionOffset;
        tx.record.state = "executed";
        tx.record.finishedAt = this.#now().toISOString();
        const session = this.#sessions.get(tx.sessionId);
        if (session !== undefined)
          this.#emit(session, "txChanged", {
            status: "executed",
            commandId: tx.record.commandId,
            payload: { updateId: outcome.updateId, completionOffset: outcome.completionOffset },
          } satisfies TxChangedEvent);
        this.#ctx.log(`wallet: transaction ${tx.record.commandId} executed as ${user} on ${unit}: update ${outcome.updateId}`);
        this.#changed();
      } catch (error) {
        if (error instanceof LedgerError) {
          const code = error.kind === "unreachable" ? RPC_CODES.resourceUnavailable : RPC_CODES.transactionRejected;
          this.#finish(tx, "failed", { code, message: error.message, nodeCode: error.nodeCode });
        } else {
          this.#finish(tx, "failed", { code: RPC_CODES.internal, message: messageOf(error), nodeCode: null });
        }
        this.#ctx.log(`wallet: transaction ${tx.record.commandId} failed as ${user} on ${unit}: ${messageOf(error)}`);
      }
    })();
  }

  // Ends a transaction without an update, and tells its dApp.
  #finish(tx: Transaction, state: "failed" | "rejected" | "expired", error: NonNullable<WalletTransaction["error"]>): void {
    tx.record.state = state;
    tx.record.error = error;
    tx.record.finishedAt = this.#now().toISOString();
    const session = this.#sessions.get(tx.sessionId);
    if (session !== undefined)
      this.#emit(session, "txChanged", {
        status: "failed",
        commandId: tx.record.commandId,
        error: { code: error.code, message: error.message, ...(error.nodeCode === null ? {} : { data: { code: error.nodeCode } }) },
      } satisfies TxChangedEvent);
    this.#changed();
  }

  #trimTransactions(): void {
    if (this.#transactions.length <= TRANSACTIONS_KEPT) return;
    const kept: Transaction[] = [];
    let room = TRANSACTIONS_KEPT;
    for (const tx of this.#transactions) {
      const open = tx.record.state === "waiting" || tx.record.state === "submitting";
      if (open || room > 0) {
        kept.push(tx);
        room--;
      } else this.#tickets.delete(tx.ticketHash);
    }
    this.#transactions = kept;
  }

  // ---------------------------------------------------------------------------------------------
  // Expiry

  // Expires requests nobody decided in time, and approved connections the dApp never picked up.
  sweep(): void {
    const now = this.#now().getTime();
    for (const request of [...this.#connects.values()]) {
      if (request.state === "waiting" && now >= request.expiresAt.getTime()) {
        request.state = "expired";
        request.decidedAt = this.#now();
        this.#ctx.log(`wallet: the connection request of ${originText(request.origin)} expired: nobody approved it in time`);
        this.#changed();
      }
      const decided = request.decidedAt?.getTime() ?? null;
      if (request.state === "approved" && request.token !== null && decided !== null && now - decided >= this.#handoverMs) {
        request.token = null;
        const session = request.sessionId === null ? undefined : this.#sessions.get(request.sessionId);
        if (session !== undefined && !session.pickedUp && session.streams.size === 0)
          this.#endSession(session, "The dApp did not pick up the approved connection in time");
      }
      // A decided request is kept a while so the approval page can still say what happened.
      if (request.state !== "waiting" && request.token === null && decided !== null && now - decided >= this.#ttlMs) {
        this.#connects.delete(request.id);
        this.#tickets.delete(request.ticketHash);
      }
    }
    for (const tx of this.#transactions) {
      if (tx.record.state === "waiting" && now >= tx.expiresAt.getTime())
        this.#finish(tx, "expired", {
          code: RPC_CODES.resourceUnavailable,
          message: `Not approved within ${Math.round(this.#ttlMs / 60_000)} minutes, so it did not run`,
          nodeCode: null,
        });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The approval page

  // What the page at userUrl is told about its ticket. With `wait`, an answer that may still change
  // waits for a change, up to the poll time. An approved connection's token is answered once.
  async ticket(ticket: string, wait: boolean, signal: AbortSignal, handOver = true): Promise<TicketAnswer> {
    const deadline = Date.now() + this.#pollMs;
    for (;;) {
      this.sweep();
      const answer = this.#ticketNow(ticket);
      const settled =
        answer.kind === "unknown" ||
        (answer.kind === "connect" && answer.state !== "waiting") ||
        (answer.kind === "transaction" && answer.state !== "waiting" && answer.state !== "submitting");
      if (!wait || settled || signal.aborted || this.#stopping.signal.aborted || Date.now() >= deadline)
        return handOver ? this.#handOver(ticket, answer) : answer;
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.#waiters.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.max(0, Math.min(deadline - Date.now(), this.#sweepMs)));
        this.#waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
  }

  #ticketNow(ticket: string): TicketAnswer {
    const known = this.#tickets.get(hashOf(ticket));
    const unknown: TicketAnswer = {
      kind: "unknown",
      message: "This request is not known to Sandtable's wallet: it ended a while ago, or Sandtable restarted since.",
    };
    if (known === undefined) return unknown;
    if (known.kind === "connect") {
      const request = this.#connects.get(known.id);
      if (request === undefined) return unknown;
      return { kind: "connect", state: request.state, origin: request.origin, handedOver: request.handedOver };
    }
    const tx = this.#transactions.find((candidate) => candidate.record.id === known.id);
    if (tx === undefined) return unknown;
    return {
      kind: "transaction",
      state: tx.record.state,
      origin: tx.record.origin,
      account: { ...tx.record.account },
      commands: tx.record.commands.map((command) => ({ ...command })),
      updateId: tx.record.updateId,
      error: tx.record.error === null ? null : { code: tx.record.error.code, message: tx.record.error.message },
    };
  }

  #handOver(ticket: string, answer: TicketAnswer): TicketAnswer {
    if (answer.kind !== "connect" || answer.state !== "approved") return answer;
    const known = this.#tickets.get(hashOf(ticket));
    const request = known === undefined ? undefined : this.#connects.get(known.id);
    if (request === undefined || request.token === null || request.sessionId === null) return answer;
    const token = request.token;
    request.token = null;
    request.handedOver = true;
    return { ...answer, token, sessionId: request.sessionId, handedOver: false };
  }

  // ---------------------------------------------------------------------------------------------

  // Publishes the status once per turn of the event loop, however many changes it had, and wakes the
  // approval pages that wait.
  #changed(): void {
    for (const wake of [...this.#waiters]) wake();
    if (this.#publishing) return;
    this.#publishing = true;
    queueMicrotask(() => {
      this.#publishing = false;
      this.#ctx.events.publish(WALLET_TOPICS.status, this.snapshot());
    });
  }
}
