// The wallet's listener over real HTTP on 127.0.0.1, driven the way the dApp SDK's remote adapter
// drives a remote wallet (core/rpc-transport HttpTransport, core/provider-dapp DappAsyncProvider):
// JSON-RPC POSTs with a bearer token, and an EventSource whose token is in the query.

import assert from "node:assert/strict";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { after, before, describe, test } from "node:test";
import { APPROVE_PAGE_PATH, APPROVE_SCRIPT_PATH, EVENTS_PATH, RPC_PATH, TICKET_PATH } from "../shared/protocol.ts";
import { BODY_LIMIT, createEndpoint, isLoopbackOrigin, type WalletEndpoint } from "./endpoint.ts";
import { RPC_CODES } from "./errors.ts";
import { world, type World } from "./testing/world.ts";
import { WalletService } from "./wallet.ts";

const DAPP = "http://localhost:5173";

let w: World;
let wallet: WalletService;
let endpoint: WalletEndpoint;
let base: string;
const stop = new AbortController();

before(async () => {
  w = await world();
  wallet = new WalletService(w.ctx, { ledger: w.ledger, sweepMs: 60_000 });
  await wallet.follow(stop.signal);
  endpoint = createEndpoint(0, wallet, w.ctx.log);
  await endpoint.listen();
  base = `http://127.0.0.1:${endpoint.port}`;
  wallet.setEndpoint({ state: "listening", url: `${base}${RPC_PATH}`, port: endpoint.port, problem: null });
});

after(async () => {
  stop.abort();
  await endpoint.close();
  await w.cleanup();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function send(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(`${base}${path}`, { method, headers }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

function rpc(method: string, params: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  return send(
    "POST",
    RPC_PATH,
    { "Content-Type": "application/json", Accept: "application/json", Origin: DAPP, ...headers },
    JSON.stringify({ jsonrpc: "2.0", id: "1", method, params }),
  );
}

// Reads Server-Sent Events from the stream until `count` events arrived.
function events(
  path: string,
  headers: Record<string, string>,
  count: number,
): Promise<{ status: number; headers: IncomingHttpHeaders; events: { event: string; data: unknown }[] }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(`${base}${path}`, { headers }, (response) => {
      const seen: { event: string; data: unknown }[] = [];
      let buffer = "";
      const done = (): void => {
        outgoing.destroy();
        resolve({ status: response.statusCode ?? 0, headers: response.headers, events: seen });
      };
      if (response.statusCode !== 200) {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, events: [{ event: "body", data: JSON.parse(text) }] }));
        return;
      }
      response.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        let at: number;
        while ((at = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event !== undefined && data !== undefined) seen.push({ event, data: JSON.parse(data) });
          if (seen.length >= count) return done();
        }
      });
    });
    outgoing.on("error", (error: NodeJS.ErrnoException) => (error.code === "ECONNRESET" ? undefined : reject(error)));
    outgoing.end();
  });
}

function ticketCall(ticket: string, origin: string | null, extra: Record<string, string> = {}): Promise<Answer> {
  return send(
    "POST",
    TICKET_PATH,
    { "Content-Type": "application/json", ...(origin === null ? {} : { Origin: origin }), ...extra },
    JSON.stringify({ ticket }),
  );
}

// connect, approve on the Wallet screen, and the approval page's hand-over, over HTTP.
async function connectOverHttp(): Promise<string> {
  const connect = JSON.parse((await rpc("connect", undefined)).body) as { result: { userUrl: string } };
  const userUrl = new URL(connect.result.userUrl);
  assert.equal(userUrl.origin, base);
  const request = wallet
    .snapshot()
    .requests.filter((item) => item.kind === "connect" && item.origin === DAPP)
    .at(-1);
  assert.ok(request !== undefined);
  wallet.approve(request.id, {});
  const handed = JSON.parse((await ticketCall(userUrl.hash.slice(1), base)).body) as { token?: string };
  assert.ok(typeof handed.token === "string");
  return handed.token;
}

describe("who may call it", () => {
  test("loopback origins, the apps' gateways and dev servers alike; nothing else", () => {
    for (const origin of ["http://127.0.0.1:26100", "http://localhost:5173", "https://localhost:8443", "http://[::1]:3000", "http://app.localhost:3000"])
      assert.ok(isLoopbackOrigin(origin), origin);
    for (const origin of ["https://evil.example", "http://127.0.0.1.evil.example", "null", "file://", "http://192.168.1.5:3000"])
      assert.ok(!isLoopbackOrigin(origin), origin);
  });

  test("a Host header that is not the listener's is refused, which blocks DNS rebinding", async () => {
    const answer = await send("POST", RPC_PATH, { Host: "evil.example", "Content-Type": "application/json" }, "{}");
    assert.equal(answer.status, 403);
  });

  test("a preflight from a loopback origin gets CORS for that origin; another origin gets none", async () => {
    const allowed = await send("OPTIONS", RPC_PATH, {
      Origin: DAPP,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type",
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers["access-control-allow-origin"], DAPP);
    assert.match(String(allowed.headers["access-control-allow-headers"]), /authorization/);
    assert.match(String(allowed.headers["access-control-allow-methods"]), /POST/);
    const refused = await send("OPTIONS", RPC_PATH, { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers["access-control-allow-origin"], undefined);
    const post = await rpc("status", undefined, { Origin: "https://evil.example" });
    assert.equal(post.status, 403);
    assert.equal((JSON.parse(post.body) as { error: { code: number } }).error.code, RPC_CODES.unauthorized);
  });

  test("a client without an origin is let through, without CORS headers", async () => {
    const answer = await send("POST", RPC_PATH, { "Content-Type": "application/json" }, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "isConnected" }));
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["access-control-allow-origin"], undefined);
  });
});

describe("JSON-RPC over HTTP", () => {
  test("answers are 200 JSON-RPC responses with CORS for the page, errors included", async () => {
    const answer = await rpc("status", undefined);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["access-control-allow-origin"], DAPP);
    assert.match(String(answer.headers["content-type"]), /application\/json/);
    const body = JSON.parse(answer.body) as { jsonrpc: string; id: string; result: { connection: { isConnected: boolean } } };
    assert.deepEqual([body.jsonrpc, body.id, body.result.connection.isConnected], ["2.0", "1", false]);
    const missing = JSON.parse((await rpc("listAccounts", undefined)).body) as { error: { code: number } };
    assert.equal(missing.error.code, RPC_CODES.unauthorized);
  });

  test("a body over the limit is 413 with -32005; GET says what the URL is; other methods are 405", async () => {
    const big = await send("POST", RPC_PATH, { "Content-Type": "application/json", Origin: DAPP }, " ".repeat(BODY_LIMIT + 1));
    assert.equal(big.status, 413);
    assert.equal((JSON.parse(big.body) as { error: { code: number } }).error.code, RPC_CODES.limitExceeded);
    const get = await send("GET", RPC_PATH, { Origin: DAPP });
    assert.equal(get.status, 200);
    assert.match(get.body, /rpcUrl/);
    assert.equal((await send("PUT", RPC_PATH, { Origin: DAPP }, "{}")).status, 405);
    assert.equal((await send("GET", "/nowhere")).status, 404);
  });
});

describe("the dApp SDK's flow", () => {
  test("connect, the approval page's hand-over, the event stream with ?token=, and a transaction's events", async () => {
    const token = await connectOverHttp();
    const status = JSON.parse((await rpc("status", undefined, { Authorization: `Bearer ${token}` })).body) as {
      result: { connection: { isConnected: boolean }; session: { accessToken: string } };
    };
    assert.equal(status.result.connection.isConnected, true);
    assert.equal(status.result.session.accessToken, token);

    // The events the approval sent wait for the stream; then a transaction's pending event.
    const stream = events(`${EVENTS_PATH}?token=${encodeURIComponent(token)}`, { Origin: DAPP, Accept: "text/event-stream" }, 3);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const prepared = JSON.parse(
      (
        await rpc(
          "prepareExecute",
          { commandId: "http-1", commands: [{ CreateCommand: { templateId: "#a:B:C", createArguments: {} } }] },
          { Authorization: `Bearer ${token}` },
        )
      ).body,
    ) as {
      result: { userUrl: string };
    };
    assert.match(prepared.result.userUrl, new RegExp(`^${base}${APPROVE_PAGE_PATH}#`));
    const seen = await stream;
    assert.equal(seen.status, 200);
    assert.equal(seen.headers["access-control-allow-origin"], DAPP);
    assert.match(String(seen.headers["content-type"]), /text\/event-stream/);
    assert.deepEqual(
      seen.events.map((item) => item.event),
      ["connected", "statusChanged", "txChanged"],
    );
    // Each event's data is the JSON array of its arguments, as the SDK spreads it.
    assert.deepEqual(seen.events[2]?.data, [{ status: "pending", commandId: "http-1" }]);
  });

  test("the stream takes the token in Authorization too, and refuses a stream without a session with 401", async () => {
    const token = await connectOverHttp();
    const withHeader = await events(EVENTS_PATH, { Origin: DAPP, Authorization: `Bearer ${token}` }, 2);
    assert.equal(withHeader.status, 200);
    const refused = await events(`${EVENTS_PATH}?token=stw_nope`, { Origin: DAPP }, 1);
    assert.equal(refused.status, 401);
    const refusal = refused.events[0]?.data as { error: { code: number } } | undefined;
    assert.equal(refusal?.error.code, RPC_CODES.unauthorized);
    const otherOrigin = await events(`${EVENTS_PATH}?token=${encodeURIComponent(token)}`, { Origin: "http://localhost:9999" }, 1);
    assert.equal(otherOrigin.status, 401, "a session is bound to its origin");
  });

  test("the approval page's call is for the wallet's own origin only", async () => {
    const connect = JSON.parse((await rpc("connect", undefined)).body) as { result: { userUrl: string } };
    const ticket = new URL(connect.result.userUrl).hash.slice(1);
    assert.equal((await ticketCall(ticket, null)).status, 403);
    assert.equal((await ticketCall(ticket, DAPP)).status, 403);
    assert.equal((await ticketCall(ticket, base, { "Sec-Fetch-Site": "cross-site" })).status, 403);
    const own = await ticketCall(ticket, base, { "Sec-Fetch-Site": "same-origin" });
    assert.equal(own.status, 200);
    assert.deepEqual(JSON.parse(own.body), { kind: "connect", state: "waiting", origin: DAPP, handedOver: false });
    assert.equal(own.headers["access-control-allow-origin"], undefined);
  });

  test("the pages: the approval page loads its script from its own origin under a strict policy", async () => {
    const page = await send("GET", APPROVE_PAGE_PATH);
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-security-policy"]), /script-src 'self'/);
    assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);
    assert.match(page.body, new RegExp(`<script src="${APPROVE_SCRIPT_PATH}">`));
    assert.doesNotMatch(page.body, /<script>/);
    const script = await send("GET", APPROVE_SCRIPT_PATH);
    assert.match(String(script.headers["content-type"]), /javascript/);
    // The messages the dApp SDK listens for (core/types WalletEvent, DappAsyncProvider).
    assert.match(script.body, /SPLICE_WALLET_IDP_AUTH_SUCCESS", token: answer\.token, sessionId: answer\.sessionId \}, answer\.origin\)/);
    assert.match(script.body, /SPLICE_WALLET_BROADCAST_ORIGIN_ACK", origin: location\.origin/);
    assert.equal((await send("GET", "/")).status, 200);
  });

  test("no token reaches the log", async () => {
    await connectOverHttp();
    const leaked = w.logs.filter((line) => line.includes("stw_") || line.includes("ledger-token-"));
    assert.deepEqual(leaked, []);
  });
});
