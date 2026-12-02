import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { DAPP_API_VERSION, EVENTS_PATH, PROVIDER_ID, networkIdOf } from "../shared/protocol.ts";
import { RPC_CODES } from "./errors.ts";
import { LedgerError } from "./ledger.ts";
import { BATCH_LIMIT, handleRpc, type RpcResponse } from "./rpc.ts";
import { PARTIES, RecordingSink, until, world, type World } from "./testing/world.ts";
import { WalletService, type Caller } from "./wallet.ts";

const ORIGIN = "http://127.0.0.1:26100";
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface Setup {
  w: World;
  wallet: WalletService;
  stop: AbortController;
}

async function setup(): Promise<Setup> {
  const w = await world();
  cleanups.push(w.cleanup);
  const wallet = new WalletService(w.ctx, { ledger: w.ledger, sweepMs: 60_000 });
  const stop = new AbortController();
  cleanups.push(async () => stop.abort());
  await wallet.follow(stop.signal);
  wallet.setEndpoint({ state: "listening", url: "http://127.0.0.1:41234/api/v0/dapp", port: 41234, problem: null });
  return { w, wallet, stop };
}

async function rpc(wallet: WalletService, caller: Caller, method: string, params?: unknown, id: number | string = 1): Promise<RpcResponse> {
  const answer = await handleRpc(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }), {
    wallet,
    caller,
    signal: new AbortController().signal,
    log: () => undefined,
  });
  assert.ok(answer !== null && !Array.isArray(answer));
  return answer;
}

function result(response: RpcResponse): unknown {
  assert.ok("result" in response, `expected a result, got ${JSON.stringify(response)}`);
  return response.result;
}

function error(response: RpcResponse): { code: number; message: string; data?: unknown } {
  assert.ok("error" in response, `expected an error, got ${JSON.stringify(response)}`);
  return response.error;
}

// Connects a dApp the way the approval page does: connect, approve on the Wallet screen, and take
// the token the page hands over.
async function connected(wallet: WalletService, origin: string | null = ORIGIN, primary?: string): Promise<Caller> {
  const answer = result(await rpc(wallet, { origin, token: null }, "connect")) as { userUrl: string };
  const ticket = new URL(answer.userUrl).hash.slice(1);
  const request = wallet.snapshot().requests.find((item) => item.kind === "connect");
  assert.ok(request !== undefined);
  wallet.approve(request.id, primary === undefined ? {} : { primary });
  const handed = await wallet.ticket(ticket, false, new AbortController().signal);
  assert.equal(handed.kind, "connect");
  assert.ok(handed.kind === "connect" && handed.token !== undefined);
  return { origin, token: handed.token ?? null };
}

const CREATE = { CreateCommand: { templateId: "#hello:Hello:Token", createArguments: { issuer: PARTIES.issuer, owner: PARTIES.alice, description: "x" } } };

describe("JSON-RPC 2.0", () => {
  test("a body that is not JSON is a parse error, with id null", async () => {
    const { wallet } = await setup();
    const answer = await handleRpc("{not json", { wallet, caller: { origin: null, token: null }, signal: new AbortController().signal, log: () => undefined });
    assert.deepEqual(answer, { jsonrpc: "2.0", id: null, error: { code: RPC_CODES.parseError, message: "Parse error: the body is not JSON" } });
  });

  test("requests that are not request objects are invalid requests", async () => {
    const { wallet } = await setup();
    const ctx = { wallet, caller: { origin: null, token: null }, signal: new AbortController().signal, log: () => undefined };
    for (const body of [
      '"status"',
      "[]",
      JSON.stringify({ id: 1, method: "status" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: 7 }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "status", params: "x" }),
    ]) {
      const answer = (await handleRpc(body, ctx)) as RpcResponse;
      assert.equal(error(answer).code, RPC_CODES.invalidRequest, body);
    }
    const objectId = (await handleRpc(JSON.stringify({ jsonrpc: "2.0", id: { a: 1 }, method: "status" }), ctx)) as RpcResponse;
    assert.equal(error(objectId).code, RPC_CODES.invalidRequest);
    assert.equal(objectId.id, null);
  });

  test("an unknown method, and an event called as a method, are method not found", async () => {
    const { wallet } = await setup();
    const caller = { origin: ORIGIN, token: null };
    assert.equal(error(await rpc(wallet, caller, "eth_accounts")).code, RPC_CODES.methodNotFound);
    for (const event of ["txChanged", "accountsChanged", "connected", "onStatusChanged", "messageSignature"]) {
      const failed = error(await rpc(wallet, caller, event));
      assert.equal(failed.code, RPC_CODES.methodNotFound);
      assert.match(failed.message, new RegExp(EVENTS_PATH));
    }
  });

  test("a batch answers each request with an id, in order; notifications get nothing", async () => {
    const { wallet } = await setup();
    const ctx = { wallet, caller: { origin: ORIGIN, token: null }, signal: new AbortController().signal, log: () => undefined };
    const answer = await handleRpc(
      JSON.stringify([
        { jsonrpc: "2.0", id: "a", method: "isConnected" },
        { jsonrpc: "2.0", method: "status" },
        { jsonrpc: "2.0", id: "b", method: "nope" },
      ]),
      ctx,
    );
    assert.ok(Array.isArray(answer));
    assert.deepEqual(
      answer.map((item) => item.id),
      ["a", "b"],
    );
    assert.equal(await handleRpc(JSON.stringify({ jsonrpc: "2.0", method: "status" }), ctx), null);
    const tooMany = (await handleRpc(
      JSON.stringify(Array.from({ length: BATCH_LIMIT + 1 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "status" }))),
      ctx,
    )) as RpcResponse;
    assert.equal(error(tooMany).code, RPC_CODES.limitExceeded);
  });
});

describe("the dApp API's methods", () => {
  test("status and isConnected before connecting: not connected, with the provider", async () => {
    const { wallet } = await setup();
    const caller = { origin: ORIGIN, token: null };
    const status = result(await rpc(wallet, caller, "status")) as Record<string, unknown>;
    assert.deepEqual(status["provider"], {
      id: PROVIDER_ID,
      version: DAPP_API_VERSION,
      providerType: "remote",
      url: "http://127.0.0.1:41234/api/v0/dapp",
      userUrl: "http://127.0.0.1:41234/",
    });
    assert.deepEqual(status["connection"], { isConnected: false, reason: "Not connected: call connect", isNetworkConnected: true });
    assert.equal(status["session"], undefined);
    assert.deepEqual(result(await rpc(wallet, caller, "isConnected")), { isConnected: false, reason: "Not connected: call connect", isNetworkConnected: true });
  });

  test("methods that need a connection answer 4100 Unauthorized without one, or with an unknown token", async () => {
    const { wallet } = await setup();
    for (const caller of [
      { origin: ORIGIN, token: null },
      { origin: ORIGIN, token: "stw_unknown" },
    ]) {
      for (const [method, params] of [
        ["listAccounts", undefined],
        ["getPrimaryAccount", undefined],
        ["getActiveNetwork", undefined],
        ["prepareExecute", { commands: [CREATE] }],
        ["ledgerApi", { requestMethod: "get", resource: "/v2/state/ledger-end" }],
      ] as const) {
        assert.equal(error(await rpc(wallet, caller, method, params)).code, RPC_CODES.unauthorized, method);
      }
    }
  });

  test("connect waits for the person: isConnected false, a userUrl on the wallet's origin with a ticket in its fragment", async () => {
    const { wallet, w } = await setup();
    const answer = result(await rpc(wallet, { origin: ORIGIN, token: null }, "connect")) as Record<string, unknown>;
    assert.equal(answer["isConnected"], false);
    assert.equal(answer["isNetworkConnected"], true);
    assert.match(String(answer["reason"]), /Wallet screen/);
    const url = new URL(String(answer["userUrl"]));
    assert.equal(url.origin, "http://127.0.0.1:41234");
    assert.equal(url.pathname, "/approve");
    assert.equal(url.search, "");
    assert.ok(url.hash.length > 20);
    const [request] = wallet.snapshot().requests;
    assert.equal(request?.kind, "connect");
    assert.equal(request?.origin, ORIGIN);
    assert.ok(w.logs.some((line) => line.includes(`${ORIGIN} asks to connect`)));
  });

  test("once connected: status carries the session, accounts list the seed users with a primary party, and the primary one is marked", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet, ORIGIN, PARTIES.issuer);
    assert.ok(caller.token?.startsWith("stw_"));
    const status = result(await rpc(wallet, caller, "status")) as Record<string, unknown>;
    assert.deepEqual(status["connection"], { isConnected: true, reason: "Connected", isNetworkConnected: true });
    assert.deepEqual(status["network"], { networkId: networkIdOf("demo") });
    assert.deepEqual(status["session"], { accessToken: caller.token, userId: "issuer-app" });
    assert.equal((result(await rpc(wallet, caller, "isConnected")) as { isConnected: boolean }).isConnected, true);
    assert.deepEqual(result(await rpc(wallet, caller, "getActiveNetwork")), { networkId: "canton:sandtable-demo" });
    const accounts = result(await rpc(wallet, caller, "listAccounts")) as Record<string, unknown>[];
    assert.deepEqual(
      accounts.map((account) => [account["hint"], account["partyId"], account["primary"]]),
      [
        ["alice", PARTIES.alice, false],
        ["issuer", PARTIES.issuer, true],
        ["bob", PARTIES.bob, false],
      ],
    );
    assert.deepEqual(accounts[1], {
      primary: true,
      partyId: PARTIES.issuer,
      status: "allocated",
      hint: "issuer",
      publicKey: "1220aa11",
      namespace: "1220aa11",
      networkId: "canton:sandtable-demo",
      signingProviderId: "participant",
    });
    assert.equal((result(await rpc(wallet, caller, "getPrimaryAccount")) as { partyId: string }).partyId, PARTIES.issuer);
  });

  test("a session is bound to the origin it connected from", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    assert.equal(error(await rpc(wallet, { origin: "http://localhost:5173", token: caller.token }, "listAccounts")).code, RPC_CODES.unauthorized);
    assert.equal(error(await rpc(wallet, { origin: null, token: caller.token }, "listAccounts")).code, RPC_CODES.unauthorized);
  });

  test("connect while connected answers connected, with a ticket that hands the same token back, and says so on the stream", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    const answer = result(await rpc(wallet, caller, "connect")) as { isConnected: boolean; userUrl: string };
    assert.equal(answer.isConnected, true);
    const again = await wallet.ticket(new URL(answer.userUrl).hash.slice(1), false, new AbortController().signal);
    assert.ok(again.kind === "connect" && again.state === "approved");
    assert.equal(again.kind === "connect" ? again.token : undefined, caller.token);
    assert.equal((sink.named("statusChanged").at(-1) as { connection: { isConnected: boolean } }).connection.isConnected, true);
  });

  test("signMessage is refused with 4200: local parties hold no key", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    const failed = error(await rpc(wallet, caller, "signMessage", { message: "hello" }));
    assert.equal(failed.code, RPC_CODES.unsupportedMethod);
    assert.match(failed.message, /cannot sign messages/);
    assert.equal(error(await rpc(wallet, caller, "signMessage", {})).code, RPC_CODES.invalidParams);
  });

  test("prepareExecuteAndWait is the sync API's: 4200, pointing at prepareExecute and txChanged", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    const failed = error(await rpc(wallet, caller, "prepareExecuteAndWait", { commands: [CREATE] }));
    assert.equal(failed.code, RPC_CODES.unsupportedMethod);
    assert.match(failed.message, /prepareExecute/);
  });

  test("disconnect ends the session: its stream hears statusChanged not connected and closes, and the token stops working", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    assert.equal(result(await rpc(wallet, caller, "disconnect")), null);
    const last = sink.named("statusChanged").at(-1) as { connection: { isConnected: boolean; reason: string } };
    assert.deepEqual([last.connection.isConnected, last.connection.reason], [false, "Disconnected by the dApp"]);
    assert.ok(sink.closed);
    assert.equal(error(await rpc(wallet, caller, "listAccounts")).code, RPC_CODES.unauthorized);
    assert.equal(result(await rpc(wallet, { origin: ORIGIN, token: null }, "disconnect")), null);
  });
});

describe("prepareExecute", () => {
  test("params are taken by name, by position, or wrapped in params; bad ones are -32602", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    for (const params of [{ commands: [CREATE] }, [{ commands: [CREATE] }], { params: { commands: [CREATE] } }]) {
      const answer = result(await rpc(wallet, caller, "prepareExecute", params)) as { userUrl: string };
      assert.match(answer.userUrl, /^http:\/\/127\.0\.0\.1:41234\/approve#/);
    }
    for (const params of [
      {},
      { commands: [] },
      { commands: [{ Nope: {} }] },
      { commands: [{ CreateCommand: {}, ExerciseCommand: {} }] },
      { commands: [CREATE], actAs: "x" },
    ]) {
      const failed = error(await rpc(wallet, caller, "prepareExecute", params));
      assert.equal(failed.code, RPC_CODES.invalidParams, JSON.stringify(params));
    }
  });

  test("acting as a party that is not one of the wallet's accounts is 4100", async () => {
    const { wallet } = await setup();
    const caller = await connected(wallet);
    const failed = error(await rpc(wallet, caller, "prepareExecute", { commands: [CREATE], actAs: ["mallory::1220ff"] }));
    assert.equal(failed.code, RPC_CODES.unauthorized);
    assert.match(failed.message, /mallory/);
  });

  test("it emits txChanged pending at once, and waits on the Wallet screen with what it would do", async () => {
    const { wallet, w } = await setup();
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    const exercise = { ExerciseCommand: { templateId: "#hello:Hello:Token", contractId: "00abc", choice: "Offer", choiceArgument: { newOwner: PARTIES.bob } } };
    await rpc(wallet, caller, "prepareExecute", { commandId: "cmd-1", commands: [CREATE, exercise], readAs: [PARTIES.alice] });
    assert.deepEqual(sink.named("txChanged"), [{ status: "pending", commandId: "cmd-1" }]);
    const request = wallet.snapshot().requests.find((item) => item.kind === "transaction");
    assert.ok(request?.kind === "transaction");
    assert.deepEqual(request.account, { alias: "alice", unit: "bank-a", user: "alice-app", partyId: PARTIES.alice });
    assert.deepEqual(request.actAs, [PARTIES.alice]);
    assert.deepEqual(request.readAs, [PARTIES.alice]);
    assert.deepEqual(
      request.commands.map((command) => [command.kind, command.templateId, command.choice, command.contractId]),
      [
        ["create", "#hello:Hello:Token", null, null],
        ["exercise", "#hello:Hello:Token", "Offer", "00abc"],
      ],
    );
    assert.equal(w.ledger.calls.length, 0, "nothing runs before approval");
  });

  test("approved, it submits as the account's user and reports executed with the update id and completion offset", async () => {
    const { wallet, w } = await setup();
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    await rpc(wallet, caller, "prepareExecute", {
      commandId: "cmd-2",
      commands: [CREATE],
      actAs: [PARTIES.issuer],
      disclosedContracts: [{ createdEventBlob: "blob" }],
    });
    const request = wallet.snapshot().requests.find((item) => item.kind === "transaction");
    assert.ok(request !== undefined);
    wallet.approve(request.id, {});
    await until(() => sink.named("txChanged").length === 2, "txChanged executed");
    assert.deepEqual(sink.named("txChanged")[1], { status: "executed", commandId: "cmd-2", payload: { updateId: "1220update", completionOffset: 42 } });
    const [submitted] = w.ledger.calls;
    assert.equal(submitted?.kind, "submit");
    assert.equal(submitted?.base, "http://127.0.0.1:20175");
    assert.equal(submitted?.token, "ledger-token-issuer-app-bank-a");
    assert.deepEqual(submitted?.body, {
      commands: [CREATE],
      commandId: "cmd-2",
      actAs: [PARTIES.issuer],
      userId: "issuer-app",
      disclosedContracts: [{ createdEventBlob: "blob" }],
    });
    const [tx] = wallet.snapshot().transactions;
    assert.deepEqual([tx?.state, tx?.updateId, tx?.completionOffset], ["executed", "1220update", 42]);
  });

  test("a node's refusal is txChanged failed with -32003 and the node's error", async () => {
    const { wallet, w } = await setup();
    w.ledger.submitAnswer = new LedgerError(
      "refused",
      "DAML_INTERPRETATION_ERROR: Interpretation error: Error: User abort: not allowed",
      400,
      "DAML_INTERPRETATION_ERROR",
    );
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    await rpc(wallet, caller, "prepareExecute", { commandId: "cmd-3", commands: [CREATE] });
    wallet.approve(wallet.snapshot().requests[0]?.id ?? "", {});
    await until(() => sink.named("txChanged").length === 2, "txChanged failed");
    assert.deepEqual(sink.named("txChanged")[1], {
      status: "failed",
      commandId: "cmd-3",
      error: {
        code: RPC_CODES.transactionRejected,
        message: "DAML_INTERPRETATION_ERROR: Interpretation error: Error: User abort: not allowed",
        data: { code: "DAML_INTERPRETATION_ERROR" },
      },
    });
  });

  test("a node that cannot be reached is -32002", async () => {
    const { wallet, w } = await setup();
    w.ledger.submitAnswer = new LedgerError("unreachable", "the JSON Ledger API at http://127.0.0.1:20175 does not answer: nothing listens there");
    const caller = await connected(wallet);
    const sink = new RecordingSink();
    wallet.attach(caller, sink);
    await rpc(wallet, caller, "prepareExecute", { commandId: "cmd-4", commands: [CREATE] });
    wallet.approve(wallet.snapshot().requests[0]?.id ?? "", {});
    await until(() => sink.named("txChanged").length === 2, "txChanged failed");
    assert.equal((sink.named("txChanged")[1] as { error: { code: number } }).error.code, RPC_CODES.resourceUnavailable);
  });
});

describe("ledgerApi", () => {
  test("a read is passed on as the primary account, with path parameters and query filled in", async () => {
    const { wallet, w } = await setup();
    const caller = await connected(wallet, ORIGIN, PARTIES.bob);
    w.ledger.callAnswer = { partyDetails: [] };
    const answer = await rpc(wallet, caller, "ledgerApi", {
      requestMethod: "GET",
      resource: "/v2/parties/{party}",
      path: { party: PARTIES.bob },
      query: { "identity-provider-id": "", parties: ["a", "b"] },
    });
    assert.deepEqual(result(answer), { partyDetails: [] });
    assert.deepEqual(w.ledger.calls[0], {
      kind: "call",
      base: "http://127.0.0.1:20275",
      token: "ledger-token-bob-app-bank-b",
      request: { method: "get", path: `/v2/parties/${encodeURIComponent(PARTIES.bob)}`, query: "identity-provider-id=&parties=a&parties=b", body: undefined },
    });
    await rpc(wallet, caller, "ledgerApi", { requestMethod: "post", resource: "/v2/state/active-contracts", body: { activeAtOffset: 3 } });
    assert.deepEqual(w.ledger.calls[1]?.request?.body, { activeAtOffset: 3 });
  });

  test("anything that writes is refused with 4100, and a path that is not the Ledger API's with -32602", async () => {
    const { wallet, w } = await setup();
    const caller = await connected(wallet);
    for (const [requestMethod, resource] of [
      ["post", "/v2/commands/submit-and-wait"],
      ["post", "/v2/commands/async/submit"],
      ["post", "/v2/interactive-submission/execute"],
      ["post", "/v2/parties"],
      ["post", "/v2/dars"],
      ["patch", "/v2/users/{user-id}"],
      ["delete", "/v2/users/{user-id}"],
    ]) {
      const failed = error(await rpc(wallet, caller, "ledgerApi", { requestMethod, resource, path: { "user-id": "x" } }));
      assert.equal(failed.code, RPC_CODES.unauthorized, `${requestMethod} ${resource}`);
      assert.match(failed.message, /prepareExecute/);
    }
    for (const resource of ["/v2/../admin", "/livez", "/v2/state/ledger-end?x=1", "/v2/users/{user-id}"]) {
      assert.equal(error(await rpc(wallet, caller, "ledgerApi", { requestMethod: "get", resource })).code, RPC_CODES.invalidParams, resource);
    }
    assert.equal(error(await rpc(wallet, caller, "ledgerApi", { requestMethod: "head", resource: "/v2/version" })).code, RPC_CODES.invalidParams);
    assert.equal(w.ledger.calls.length, 0);
  });

  test("the node's errors become CIP-103 codes, with the node's code in data", async () => {
    const { wallet, w } = await setup();
    const caller = await connected(wallet);
    const cases: [LedgerError, number][] = [
      [new LedgerError("refused", "NA: A security-sensitive error has been received", 401, "NA"), RPC_CODES.unauthorized],
      [new LedgerError("refused", "UPDATE_NOT_FOUND: no such update", 404, "UPDATE_NOT_FOUND"), RPC_CODES.resourceNotFound],
      [new LedgerError("refused", "HTTP 400: Invalid value for: body", 400), RPC_CODES.invalidParams],
      [new LedgerError("refused", "boom", 500, "INTERNAL"), RPC_CODES.internal],
      [new LedgerError("unreachable", "nothing listens there"), RPC_CODES.resourceUnavailable],
    ];
    for (const [failure, code] of cases) {
      w.ledger.callAnswer = failure;
      const failed = error(await rpc(wallet, caller, "ledgerApi", { requestMethod: "get", resource: "/v2/version" }));
      assert.equal(failed.code, code, failure.message);
      assert.deepEqual(failed.data, { status: failure.status, code: failure.nodeCode });
    }
  });
});
