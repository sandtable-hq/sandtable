// Qualification of the wallet feature against a running daemon and network: Sandtable's CIP-103
// endpoint driven over HTTP the way the dApp SDK's remote adapter drives a remote wallet, with each
// approval made through the routes for the person's session. Not part of `npm test`: it needs Docker
// and the hello example up, which `sandtable open examples/hello` brings (its seed gives issuer-app
// and alice-app primary parties on bank-a, and bob-app on bank-b, and its DAR has Hello:Token).
//
//   SANDTABLE_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<session token> \
//   node --test e2e/wallet/wallet.qual.ts
//
// It only adds: one Token contract, created by the issuer for alice. It connects as a client without
// an origin, so it needs no browser. What it proves:
//
//   1. the endpoint listens at the URL GET /api/wallet gives, and lists the seed users with a
//      primary party as accounts
//   2. connect waits for approval; approving hands the session token to the approval page once
//   3. listAccounts and getPrimaryAccount answer as the chosen primary account
//   4. prepareExecute waits; approved, it runs on the node, and the event stream reports pending and
//      then executed with an update id and completion offset that the node itself returns through
//      ledgerApi; rejected, it reports failed with 4001 and nothing runs
//   5. ledgerApi refuses a submission
//   6. disconnect ends the session
//
// Assumes: the hello example's template id and create arguments as examples/hello/daml/src/Hello.daml
// writes them; and that the JSON Ledger API answers /v2/updates/update-by-id with the update when the
// filter names the submitting party (docs.canton.network, JSON Ledger API 3.7.5, UpdateFormat).

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { after, before, describe, test } from "node:test";
import { TOKEN_HEADER, pathOf, tokenHeaderValue, type RouteDef } from "@sandtable/model";
import { EVENTS_PATH, RPC_PATH, TICKET_PATH, walletRoutes, type WalletStatus } from "@sandtable/feature-wallet/shared";

const env = { url: process.env["SANDTABLE_URL"], token: process.env["SANDTABLE_TOKEN"] };
const ready = env.url !== undefined && env.token !== undefined;
const TEMPLATE = "#sandtable-hello:Hello:Token";

async function call<Params, Body, Response>(
  route: RouteDef<Params, Body, Response>,
  input: { params?: Record<string, string>; body?: Body } = {},
): Promise<Response> {
  const response = await fetch(`${env.url}${pathOf(route, input.params)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(env.token ?? ""), "Content-Type": "application/json" },
    body: input.body === undefined ? null : JSON.stringify(input.body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route.method} ${route.path}: ${response.status} ${text}`);
  return JSON.parse(text) as Response;
}

// node:http, so the approval page's call can carry the wallet's own Origin, as the page does.
function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      url,
      { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers } },
      (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, json: text === "" ? null : (JSON.parse(text) as unknown) }));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(JSON.stringify(body));
  });
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean, seconds = 60): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

describe("wallet qualification", { skip: ready ? false : "set SANDTABLE_URL and SANDTABLE_TOKEN of a daemon running the hello example" }, () => {
  let status: WalletStatus;
  let rpcUrl = "";
  let origin = "";
  let session = "";
  let id = 0;
  const seen: { event: string; args: unknown[] }[] = [];
  const stream = new AbortController();

  async function rpc(method: string, params?: unknown): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
    const answer = await post(
      rpcUrl,
      { jsonrpc: "2.0", id: ++id, method, ...(params === undefined ? {} : { params }) },
      session === "" ? {} : { Authorization: `Bearer ${session}` },
    );
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return answer.json as { result?: unknown; error?: { code: number; message: string } };
  }

  async function waitingRequest(kind: "connect" | "transaction"): Promise<string> {
    const found = await eventually(
      () => call(walletRoutes.status),
      (value) => value.requests.some((request) => request.kind === kind),
      10,
    );
    const request = found.requests.filter((item) => item.kind === kind).at(-1);
    assert.ok(request !== undefined, `a ${kind} request waits`);
    return request.id;
  }

  before(async () => {
    status = await call(walletRoutes.status);
    assert.equal(status.endpoint.state, "listening", status.endpoint.problem ?? "");
    rpcUrl = status.endpoint.url ?? "";
    origin = new URL(rpcUrl).origin;
  });

  after(() => stream.abort());

  test("the endpoint lists the seed users with a primary party as accounts", () => {
    const allocated = status.accounts.filter((account) => account.partyId !== null).map((account) => `${account.user}@${account.unit}`);
    for (const expected of ["issuer-app@bank-a", "alice-app@bank-a", "bob-app@bank-b"])
      assert.ok(allocated.includes(expected), `${expected} in ${allocated.join(", ")}`);
  });

  test("connect waits for approval, and the approval page gets the session token once", async () => {
    const connect = (await rpc("connect")).result as { isConnected: boolean; userUrl: string };
    assert.equal(connect.isConnected, false);
    const ticket = new URL(connect.userUrl).hash.slice(1);
    const issuer = status.accounts.find((account) => account.user === "issuer-app")?.partyId ?? "";
    await call(walletRoutes.approve, { params: { id: await waitingRequest("connect") }, body: { primary: issuer } });
    const handed = await post(`${origin}${TICKET_PATH}`, { ticket }, { Origin: origin });
    const token = (handed.json as { token?: string }).token;
    assert.ok(typeof token === "string");
    const again = await post(`${origin}${TICKET_PATH}`, { ticket }, { Origin: origin });
    assert.equal((again.json as { token?: string }).token, undefined);
    session = token;
    const primary = (await rpc("getPrimaryAccount")).result as { partyId: string; hint: string };
    assert.deepEqual([primary.partyId, primary.hint], [issuer, "issuer"]);
    const accounts = (await rpc("listAccounts")).result as { primary: boolean }[];
    assert.equal(accounts.filter((account) => account.primary).length, 1);

    // The event stream, as the SDK's EventSource opens it.
    void (async () => {
      const response = await fetch(`${rpcUrl}${EVENTS_PATH.slice(RPC_PATH.length)}?token=${encodeURIComponent(session)}`, { signal: stream.signal });
      const reader = response.body?.getReader();
      let buffer = "";
      for (;;) {
        const chunk = await reader?.read();
        if (chunk === undefined || chunk.done) return;
        buffer += new TextDecoder().decode(chunk.value);
        let at: number;
        while ((at = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event !== undefined && data !== undefined) seen.push({ event, args: JSON.parse(data) as unknown[] });
        }
      }
    })().catch(() => undefined);
  });

  test("an approved transaction runs, and the stream reports pending, then executed with the node's update", async () => {
    const accounts = (await rpc("listAccounts")).result as { partyId: string; hint: string }[];
    const issuer = accounts.find((account) => account.hint === "issuer")?.partyId ?? "";
    const alice = accounts.find((account) => account.hint === "alice")?.partyId ?? "";
    const commandId = `qual-wallet-${Date.now().toString(36)}`;
    const prepared = await rpc("prepareExecute", {
      commandId,
      commands: [{ CreateCommand: { templateId: TEMPLATE, createArguments: { issuer, owner: alice, description: "from the wallet qualification" } } }],
    });
    assert.ok((prepared.result as { userUrl?: string }).userUrl?.startsWith(`${origin}/approve#`));
    await call(walletRoutes.approve, { params: { id: await waitingRequest("transaction") }, body: {} });
    const txs = (): { status: string; commandId: string; payload?: { updateId: string; completionOffset: number } }[] =>
      seen.filter((item) => item.event === "txChanged").map((item) => item.args[0] as never);
    await eventually(
      async () => txs(),
      (list) => list.some((tx) => tx.commandId === commandId && tx.status !== "pending"),
      120,
    );
    const mine = txs().filter((tx) => tx.commandId === commandId);
    assert.deepEqual(
      mine.map((tx) => tx.status),
      ["pending", "executed"],
      JSON.stringify(mine),
    );
    const executed = mine[1]?.payload;
    assert.ok(executed !== undefined && executed.updateId !== "" && executed.completionOffset > 0);
    const update = await rpc("ledgerApi", {
      requestMethod: "post",
      resource: "/v2/updates/update-by-id",
      body: {
        updateId: executed.updateId,
        updateFormat: {
          includeTransactions: { eventFormat: { filtersByParty: { [issuer]: {} }, verbose: false }, transactionShape: "TRANSACTION_SHAPE_ACS_DELTA" },
        },
      },
    });
    assert.ok(update.error === undefined, JSON.stringify(update.error));
    assert.match(JSON.stringify(update.result), new RegExp(executed.updateId));
  });

  test("a rejected transaction reports failed with 4001", async () => {
    const commandId = `qual-wallet-reject-${Date.now().toString(36)}`;
    await rpc("prepareExecute", { commandId, commands: [{ CreateCommand: { templateId: TEMPLATE, createArguments: {} } }] });
    await call(walletRoutes.reject, { params: { id: await waitingRequest("transaction") } });
    const failed = await eventually(
      async () =>
        seen.filter((item) => item.event === "txChanged").map((item) => item.args[0] as { commandId: string; status: string; error?: { code: number } }),
      (list) => list.some((tx) => tx.commandId === commandId && tx.status === "failed"),
      10,
    );
    assert.equal(failed.find((tx) => tx.commandId === commandId && tx.status === "failed")?.error?.code, 4001);
  });

  test("ledgerApi refuses to submit", async () => {
    const refused = await rpc("ledgerApi", { requestMethod: "post", resource: "/v2/commands/submit-and-wait", body: {} });
    assert.equal(refused.error?.code, 4100);
  });

  test("disconnect ends the session", async () => {
    assert.equal((await rpc("disconnect")).result, null);
    assert.equal((await rpc("listAccounts")).error?.code, 4100);
  });
});
