import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { buildNetworkSnapshot, buildState } from "@sandtable/testkit";
import { WALLET_TOPICS } from "../shared/routes.ts";
import type { WalletStatus } from "../shared/types.ts";
import { RPC_CODES, RpcError } from "./errors.ts";
import { PARTIES, RecordingSink, SPEC, parsed, until, world, type World } from "./testing/world.ts";
import { WalletError, WalletService, type Caller } from "./wallet.ts";

const ORIGIN = "http://localhost:5173";
const OTHER = "http://127.0.0.1:26100";
const CREATE = { CreateCommand: { templateId: "#hello:Hello:Token", createArguments: { description: "x" } } };

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface Setup {
  w: World;
  wallet: WalletService;
  clock: { now: number };
}

async function setup(options: { ttlMs?: number; handoverMs?: number; pollMs?: number; w?: World } = {}): Promise<Setup> {
  const w = options.w ?? (await world());
  cleanups.push(w.cleanup);
  const clock = { now: Date.parse("2026-12-01T10:00:00Z") };
  const wallet = new WalletService(w.ctx, {
    ledger: w.ledger,
    now: () => new Date(clock.now),
    sweepMs: 20,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    ...(options.handoverMs === undefined ? {} : { handoverMs: options.handoverMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  });
  const stop = new AbortController();
  cleanups.push(async () => stop.abort());
  await wallet.follow(stop.signal);
  wallet.setEndpoint({ state: "listening", url: "http://127.0.0.1:41234/api/v0/dapp", port: 41234, problem: null });
  return { w, wallet, clock };
}

function ticketOf(userUrl: string): string {
  return new URL(userUrl).hash.slice(1);
}

function connectRequest(wallet: WalletService, origin: string | null): { ticket: string; id: string } {
  const answer = wallet.connect({ origin, token: null });
  const request = wallet
    .snapshot()
    .requests.filter((item) => item.kind === "connect" && item.origin === origin)
    .at(-1);
  assert.ok(request !== undefined && answer.userUrl !== undefined);
  return { ticket: ticketOf(answer.userUrl), id: request.id };
}

async function connect(wallet: WalletService, origin: string | null = ORIGIN, primary?: string): Promise<Caller> {
  const { ticket, id } = connectRequest(wallet, origin);
  wallet.approve(id, primary === undefined ? {} : { primary });
  const answer = await wallet.ticket(ticket, false, new AbortController().signal);
  assert.ok(answer.kind === "connect" && answer.token !== undefined);
  return { origin, token: answer.token };
}

function rpcCode(run: () => unknown): number {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof RpcError, String(error));
    return error.code;
  }
  assert.fail("expected an RpcError");
}

function walletErrorKind(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof WalletError, String(error));
    return error.kind;
  }
  assert.fail("expected a WalletError");
}

describe("connecting", () => {
  test("approving hands the token to the approval page once, and the events it sent wait for the dApp's stream", async () => {
    const { wallet } = await setup();
    const { ticket, id } = connectRequest(wallet, ORIGIN);
    const waiting = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.deepEqual(waiting, { kind: "connect", state: "waiting", origin: ORIGIN, handedOver: false });
    wallet.approve(id, { primary: PARTIES.bob });
    const first = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.ok(first.kind === "connect" && first.state === "approved" && typeof first.token === "string" && typeof first.sessionId === "string");
    const second = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.deepEqual(second, { kind: "connect", state: "approved", origin: ORIGIN, handedOver: true });

    const sink = new RecordingSink();
    wallet.attach({ origin: ORIGIN, token: first.token ?? null }, sink);
    assert.deepEqual(
      sink.events.map((item) => item.event),
      ["connected", "statusChanged"],
    );
    const connected = sink.named("connected")[0] as { connection: { isConnected: boolean }; session?: unknown };
    assert.equal(connected.connection.isConnected, true);
    assert.equal(connected.session, undefined, "events never carry the session token");
    const [dapp] = wallet.snapshot().dapps;
    assert.deepEqual([dapp?.origin, dapp?.primary, dapp?.pickedUp, dapp?.streams], [ORIGIN, PARTIES.bob, true, 1]);
  });

  test("a page that has no dApp window to pass the token to declines it, and leaves it for the popup", async () => {
    const { wallet } = await setup();
    const { ticket, id } = connectRequest(wallet, ORIGIN);
    wallet.approve(id, {});
    const declined = await wallet.ticket(ticket, false, new AbortController().signal, false);
    assert.deepEqual(declined, { kind: "connect", state: "approved", origin: ORIGIN, handedOver: false });
    const popup = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.ok(popup.kind === "connect" && typeof popup.token === "string");
  });

  test("the approval page's long poll wakes when the person decides", async () => {
    const { wallet } = await setup({ pollMs: 5_000 });
    const { ticket, id } = connectRequest(wallet, ORIGIN);
    const waiting = wallet.ticket(ticket, true, new AbortController().signal);
    setTimeout(() => wallet.reject(id), 30);
    const answer = await waiting;
    assert.deepEqual(answer, { kind: "connect", state: "rejected", origin: ORIGIN, handedOver: false });
    assert.equal(wallet.snapshot().dapps.length, 0);
    assert.equal((await wallet.ticket("not-a-ticket", false, new AbortController().signal)).kind, "unknown");
  });

  test("a request nobody decides expires, and cannot be approved after", async () => {
    const { wallet, clock } = await setup({ ttlMs: 60_000 });
    const { ticket, id } = connectRequest(wallet, ORIGIN);
    clock.now += 60_000;
    assert.equal(
      walletErrorKind(() => wallet.approve(id, {})),
      "decided",
    );
    const answer = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.ok(answer.kind === "connect" && answer.state === "expired");
  });

  test("an approved connection the dApp never picks up ends after the handover time", async () => {
    const { wallet, clock } = await setup({ handoverMs: 30_000 });
    const { id } = connectRequest(wallet, ORIGIN);
    wallet.approve(id, {});
    assert.equal(wallet.snapshot().dapps.length, 1);
    clock.now += 30_000;
    assert.equal(wallet.snapshot().dapps.length, 0);
  });

  test("refusals: no account yet, a primary that is not an account, a decided request, an unknown id", async () => {
    const w = await world();
    const noParties = await world();
    noParties.ctx.network.env = async () => ({ version: 1, network: "demo", audience: "a", units: [], apps: [] });
    const empty = await setup({ w: noParties });
    const { id: early } = connectRequest(empty.wallet, ORIGIN);
    assert.equal(
      walletErrorKind(() => empty.wallet.approve(early, {})),
      "invalid",
    );

    const { wallet } = await setup({ w });
    const { id } = connectRequest(wallet, ORIGIN);
    assert.equal(
      walletErrorKind(() => wallet.approve(id, { primary: "mallory::1220ff" })),
      "invalid",
    );
    wallet.approve(id, {});
    assert.equal(
      walletErrorKind(() => wallet.approve(id, {})),
      "decided",
    );
    assert.equal(
      walletErrorKind(() => wallet.reject(id)),
      "decided",
    );
    assert.equal(
      walletErrorKind(() => wallet.approve("nope", {})),
      "not-found",
    );
    assert.equal(
      walletErrorKind(() => wallet.settings("nope", {})),
      "not-found",
    );
    assert.equal(
      walletErrorKind(() => wallet.disconnectDapp("nope")),
      "not-found",
    );
  });

  test("at most 20 connections wait at once", async () => {
    const { wallet } = await setup();
    for (let i = 0; i < 20; i++) wallet.connect({ origin: `http://localhost:${3000 + i}`, token: null });
    assert.equal(
      rpcCode(() => wallet.connect({ origin: ORIGIN, token: null })),
      RPC_CODES.limitExceeded,
    );
  });
});

describe("transactions", () => {
  test("rejecting tells the dApp 4001, and nothing runs", async () => {
    const { wallet, w } = await setup();
    const caller = await connect(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    const { userUrl } = wallet.prepareExecute(caller, { commandId: "c1", commands: [CREATE] });
    const request = wallet.snapshot().requests[0];
    assert.ok(request?.kind === "transaction");
    wallet.reject(request.id);
    assert.deepEqual(sink.named("txChanged")[1], {
      status: "failed",
      commandId: "c1",
      error: { code: RPC_CODES.userRejected, message: "Rejected in Sandtable's Wallet screen" },
    });
    const page = await wallet.ticket(ticketOf(userUrl), false, new AbortController().signal);
    assert.ok(page.kind === "transaction" && page.state === "rejected");
    assert.equal(w.ledger.calls.length, 0);
    assert.equal(
      walletErrorKind(() => wallet.approve(request.id, {})),
      "decided",
    );
  });

  test("a transaction nobody approves in time expires with -32002, and never runs", async () => {
    const { wallet, w, clock } = await setup({ ttlMs: 60_000 });
    const caller = await connect(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    wallet.prepareExecute(caller, { commandId: "c2", commands: [CREATE] });
    const id = wallet.snapshot().requests[0]?.id ?? "";
    clock.now += 60_000;
    await until(() => sink.named("txChanged").length === 2, "the expiry");
    assert.equal((sink.named("txChanged")[1] as { error: { code: number } }).error.code, RPC_CODES.resourceUnavailable);
    assert.equal(
      walletErrorKind(() => wallet.approve(id, {})),
      "decided",
    );
    assert.equal(wallet.snapshot().transactions[0]?.state, "expired");
    assert.equal(w.ledger.calls.length, 0);
  });

  test("auto-approve runs one origin's transactions without asking, until it is turned off", async () => {
    const { wallet, w } = await setup();
    const caller = await connect(wallet, ORIGIN);
    const other = await connect(wallet, OTHER);
    const dapp = wallet.snapshot().dapps.find((item) => item.origin === ORIGIN);
    assert.ok(dapp !== undefined);
    wallet.settings(dapp.id, { autoApprove: true });
    assert.equal(wallet.snapshot().dapps.find((item) => item.origin === ORIGIN)?.autoApprove, true);
    assert.ok(w.logs.some((line) => line.includes(`transactions from ${ORIGIN} now run without asking`)));

    wallet.prepareExecute(caller, { commandId: "auto", commands: [CREATE] });
    await until(() => wallet.snapshot().transactions.some((tx) => tx.commandId === "auto" && tx.state === "executed"), "the auto-approved run");
    assert.equal(wallet.snapshot().transactions.find((tx) => tx.commandId === "auto")?.autoApproved, true);

    wallet.prepareExecute(other, { commandId: "asks", commands: [CREATE] });
    assert.equal(wallet.snapshot().requests.length, 1, "another origin still asks");

    wallet.settings(dapp.id, { autoApprove: false });
    wallet.prepareExecute(caller, { commandId: "asks-again", commands: [CREATE] });
    assert.equal(wallet.snapshot().requests.length, 2);
    assert.equal(w.ledger.calls.length, 1);
  });

  test("approving while the node works shows submitting, then the outcome", async () => {
    const { wallet, w } = await setup();
    w.ledger.hold = true;
    const caller = await connect(wallet);
    wallet.prepareExecute(caller, { commandId: "slow", commands: [CREATE] });
    wallet.approve(wallet.snapshot().requests[0]?.id ?? "", {});
    await until(() => w.ledger.calls.length === 1, "the submission");
    assert.equal(wallet.snapshot().transactions[0]?.state, "submitting");
    w.ledger.release();
    await until(() => wallet.snapshot().transactions[0]?.state === "executed", "the outcome");
  });

  test("disconnecting a dApp from the Wallet screen ends its waiting transactions with 4900, and tells its stream", async () => {
    const { wallet } = await setup();
    const caller = await connect(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    wallet.prepareExecute(caller, { commandId: "left", commands: [CREATE] });
    const dapp = wallet.snapshot().dapps[0];
    assert.ok(dapp !== undefined);
    wallet.disconnectDapp(dapp.id);
    const [tx] = wallet.snapshot().transactions;
    assert.deepEqual([tx?.state, tx?.error?.code], ["rejected", RPC_CODES.disconnected]);
    const last = sink.named("statusChanged").at(-1) as { connection: { isConnected: boolean; reason: string } };
    assert.deepEqual([last.connection.isConnected, last.connection.reason], [false, "Disconnected in Sandtable's Wallet screen"]);
    assert.ok(sink.closed);
    assert.equal(wallet.snapshot().requests.length, 0);
  });
});

describe("accounts", () => {
  test("changing a dApp's primary account sends it accountsChanged with the new primary", async () => {
    const { wallet } = await setup();
    const caller = await connect(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    const dapp = wallet.snapshot().dapps[0];
    assert.ok(dapp !== undefined);
    wallet.settings(dapp.id, { primary: PARTIES.issuer });
    const accounts = sink.named("accountsChanged").at(-1) as { partyId: string; primary: boolean }[];
    assert.deepEqual(
      accounts.filter((account) => account.primary).map((account) => account.partyId),
      [PARTIES.issuer],
    );
    assert.equal(wallet.primaryAccount(caller).partyId, PARTIES.issuer);
  });

  test("accounts follow the network: a party allocated later becomes an account, and connected dApps hear of it", async () => {
    const w = await world();
    const allocated: Record<string, Record<string, string>> = { "bank-a": { alice: PARTIES.alice } };
    w.ctx.network.env = async () => ({
      version: 1,
      network: "demo",
      audience: "a",
      units: Object.entries(allocated).map(([id, parties]) => ({ id, kind: "validator", endpoints: [], parties, users: [], adminToken: "x" })),
      apps: [],
    });
    const { wallet } = await setup({ w });
    const status = await wallet.walletStatus();
    assert.deepEqual(
      status.accounts.map((account) => [account.alias, account.partyId]),
      [
        ["alice", PARTIES.alice],
        ["issuer", null],
        ["bob", null],
      ],
    );
    const caller = await connect(wallet);
    assert.deepEqual(
      wallet.listAccounts(caller).map((account) => account.hint),
      ["alice"],
    );
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    allocated["bank-b"] = { bob: PARTIES.bob };
    w.deliver(buildNetworkSnapshot({ spec: parsed(SPEC), state: buildState(parsed(SPEC)) }));
    await until(() => sink.named("accountsChanged").length === 1, "accountsChanged");
    assert.deepEqual(
      (sink.named("accountsChanged")[0] as { hint: string }[]).map((account) => account.hint),
      ["alice", "bob"],
    );
  });

  test("an env that cannot be read keeps the last accounts and says why", async () => {
    const w = await world();
    const { wallet } = await setup({ w });
    w.ctx.network.env = async () => {
      throw new Error("the state file cannot be read");
    };
    await wallet.refresh();
    const status = wallet.snapshot();
    assert.equal(status.accounts.length, 3);
    assert.match(status.accountsProblem ?? "", /state file cannot be read/);
  });

  test("the network is connected while a validator that hosts an account runs", async () => {
    const w = await world();
    const { wallet } = await setup({ w });
    assert.equal(wallet.isConnected({ origin: null, token: null }).isNetworkConnected, true);
    const spec = parsed(SPEC);
    w.deliver(buildNetworkSnapshot({ spec, state: buildState(spec, { intents: { "bank-a": "stopped", "bank-b": "stopped" } }) }));
    await until(() => wallet.isConnected({ origin: null, token: null }).isNetworkConnected === false, "the network to go");
    assert.match(wallet.isConnected({ origin: null, token: null }).networkReason ?? "", /bank-a, bank-b/);
  });
});

describe("secrets", () => {
  test("no session token, ticket, or ledger token reaches the status, the topic, or the log", async () => {
    const { wallet, w } = await setup();
    const { ticket, id } = connectRequest(wallet, ORIGIN);
    wallet.approve(id, {});
    const handed = await wallet.ticket(ticket, false, new AbortController().signal);
    assert.ok(handed.kind === "connect" && handed.token !== undefined);
    const caller = { origin: ORIGIN, token: handed.token };
    const { userUrl } = wallet.prepareExecute(caller, { commandId: "secret-check", commands: [CREATE] });
    wallet.approve(wallet.snapshot().requests[0]?.id ?? "", {});
    await until(() => wallet.snapshot().transactions[0]?.state === "executed", "the run");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const published = w.published.filter((item) => item.topic === WALLET_TOPICS.status);
    assert.ok(published.length > 0);
    const everything = JSON.stringify([published, w.logs, await wallet.walletStatus()]);
    const secrets = [handed.token ?? "", ticket, ticketOf(userUrl), "ledger-token-"];
    for (const secret of secrets) assert.ok(!everything.includes(secret), `leaked ${secret.slice(0, 8)}…`);
    const status = published.at(-1)?.data as WalletStatus;
    assert.equal(status.transactions[0]?.updateId, "1220update");
  });
});
