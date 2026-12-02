// The wallet's listener on 127.0.0.1: the dApp API for remote wallets, the way the dApp SDK's remote
// adapter reaches one (canton-network/wallet 69b01e5, core/rpc-transport/src/index.ts HttpTransport
// and core/provider-dapp/src/DappAsyncProvider.ts):
//
// - POST /api/v0/dapp: JSON-RPC 2.0, `Accept` and `Content-Type: application/json`, and the session
//   token, once there is one, as `Authorization: Bearer <token>`. Answers are 200 with a JSON-RPC
//   response, errors included.
// - GET /api/v0/dapp/events: the session's events as Server-Sent Events, one SSE event per CIP-103
//   event, its data the JSON array of the event's arguments (the Wallet Gateway's sse-sink.ts). The
//   SDK's EventSource cannot set headers, so it sends the session token as the query parameter
//   `token` (docs.canton.network, Wallet Gateway dApp API, "Real-time events"); `Authorization:
//   Bearer` works too. Only that wallet session token travels this way, never a ledger token, and no
//   URL is ever logged.
// - The approval page and its one call (pages.ts), and a page at `/`.
//
// Who may call it:
// - The Host header must name this listener, which blocks DNS rebinding.
// - A browser's request must come from a loopback origin: an app gateway's, or a dev server's on
//   this machine. Those get CORS headers for their origin; any other origin is refused, and gets none.
//   A client that is not a browser sends no Origin and is let through: it still needs the person's
//   approval to connect, and its session is bound to having no origin.
// - The approval page's call is for the wallet's own origin only.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { APPROVE_PAGE_PATH, APPROVE_SCRIPT_PATH, EVENTS_PATH, RPC_PATH, TICKET_PATH } from "../shared/protocol.ts";
import { RPC_CODES } from "./errors.ts";
import { APPROVE_PAGE, APPROVE_SCRIPT, HOME_PAGE, PAGE_HEADERS } from "./pages.ts";
import { handleRpc } from "./rpc.ts";
import type { Caller, WalletService } from "./wallet.ts";

export const LISTEN_HOST = "127.0.0.1";
// The most a JSON-RPC request body may hold.
export const BODY_LIMIT = 1024 * 1024;
// How often an open event stream gets a comment, so nothing between closes it for idling.
const KEEPALIVE_MS = 15_000;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Whether a page's origin is on this machine's loopback: 127.0.0.1, localhost, [::1], or a name
// under .localhost, which browsers resolve to loopback.
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost");
}

function originOf(request: IncomingMessage): string | null {
  const origin = request.headers.origin;
  return typeof origin === "string" && origin !== "" ? origin : null;
}

function bearerOf(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export interface WalletEndpoint {
  readonly port: number;
  listen(): Promise<void>;
  close(): Promise<void>;
}

export function createEndpoint(port: number, wallet: WalletService, log: (message: string) => void): WalletEndpoint {
  let listeningPort = port;
  const sockets = new Set<Socket>();
  const closing = new AbortController();
  const hosts = (): Set<string> => new Set([`127.0.0.1:${listeningPort}`, `localhost:${listeningPort}`]);
  const ownOrigins = (): Set<string> => new Set([`http://127.0.0.1:${listeningPort}`, `http://localhost:${listeningPort}`]);

  function cors(origin: string | null): Record<string, string> {
    return origin === null ? {} : { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
  }

  function sendJson(response: ServerResponse, status: number, body: unknown, origin: string | null): void {
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...cors(origin),
    });
    response.end(JSON.stringify(body));
  }

  function rpcRefusal(response: ServerResponse, status: number, code: number, message: string, origin: string | null): void {
    sendJson(response, status, { jsonrpc: "2.0", id: null, error: { code, message } }, origin);
  }

  async function readBody(request: IncomingMessage): Promise<string | null> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > BODY_LIMIT) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  async function rpc(request: IncomingMessage, response: ServerResponse, caller: Caller): Promise<void> {
    const text = await readBody(request);
    if (text === null) return rpcRefusal(response, 413, RPC_CODES.limitExceeded, `A request body holds at most ${BODY_LIMIT} bytes`, caller.origin);
    // A caller that goes away stops what its request waits for, such as a ledgerApi call.
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    const answer = await handleRpc(text, { wallet, caller, signal: AbortSignal.any([gone.signal, closing.signal]), log });
    if (response.destroyed) return;
    if (answer === null) {
      response.writeHead(204, cors(caller.origin));
      response.end();
      return;
    }
    sendJson(response, 200, answer, caller.origin);
  }

  function events(request: IncomingMessage, response: ServerResponse, url: URL, origin: string | null): void {
    const token = bearerOf(request) ?? url.searchParams.get("token");
    // Events the session had waiting arrive while attaching, before the headers are written.
    const early: string[] = [];
    let open = false;
    const stream = {
      send(event: string, args: unknown[]) {
        const chunk = `event: ${event}\ndata: ${JSON.stringify(args)}\n\n`;
        if (!open) early.push(chunk);
        else if (!response.writableEnded) response.write(chunk);
      },
      close() {
        if (!response.writableEnded) response.end();
      },
    };
    let detach: () => void;
    try {
      detach = wallet.attach({ origin, token }, stream);
    } catch (error) {
      // Not connected: a refusal, which an EventSource does not retry.
      return rpcRefusal(response, 401, RPC_CODES.unauthorized, error instanceof Error ? error.message : String(error), origin);
    }
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...cors(origin),
    });
    response.write(": Sandtable's wallet\n\n");
    open = true;
    for (const chunk of early.splice(0)) response.write(chunk);
    const keepalive = setInterval(() => {
      if (!response.writableEnded) response.write(": keepalive\n\n");
    }, KEEPALIVE_MS);
    request.on("close", () => {
      clearInterval(keepalive);
      detach();
    });
  }

  async function ticket(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = originOf(request);
    const site = request.headers["sec-fetch-site"];
    if (origin === null || !ownOrigins().has(origin) || (typeof site === "string" && site !== "same-origin"))
      return sendJson(response, 403, { error: { code: "forbidden-origin", message: "only the wallet's own approval page asks this" } }, null);
    const text = await readBody(request);
    let body: unknown;
    try {
      body = text === null ? null : JSON.parse(text);
    } catch {
      body = null;
    }
    const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    if (typeof fields["ticket"] !== "string" || fields["ticket"] === "")
      return sendJson(response, 400, { error: { code: "invalid-request", message: "the body is { ticket, wait }" } }, null);
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    // A page with no dApp window to pass a token to says so, and gets none, so it cannot use up the
    // hand-over the dApp's own popup waits for.
    const answer = await wallet.ticket(fields["ticket"], fields["wait"] === true, AbortSignal.any([gone.signal, closing.signal]), fields["handOver"] !== false);
    if (!response.writableEnded && !response.destroyed) sendJson(response, 200, answer, null);
  }

  function page(response: ServerResponse, body: string): void {
    response.writeHead(200, PAGE_HEADERS);
    response.end(body);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!hosts().has(request.headers.host ?? "")) {
      response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not this wallet's host\n");
      return;
    }
    const url = new URL(request.url ?? "/", `http://${LISTEN_HOST}:${listeningPort}`);
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    const method = request.method ?? "GET";
    const origin = originOf(request);
    const own = origin !== null && ownOrigins().has(origin);

    if (path === RPC_PATH || path === EVENTS_PATH) {
      if (origin !== null && !own && !isLoopbackOrigin(origin))
        return rpcRefusal(
          response,
          403,
          RPC_CODES.unauthorized,
          `${origin} may not use Sandtable's wallet: only pages served from this machine's loopback addresses may, such as an app gateway's or a dev server's`,
          null,
        );
      if (method === "OPTIONS") {
        response.writeHead(204, {
          ...cors(origin),
          "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
          "Access-Control-Allow-Headers": "authorization, content-type, accept",
          "Access-Control-Max-Age": "600",
        });
        response.end();
        return;
      }
      if (path === EVENTS_PATH) {
        if (method !== "GET") return rpcRefusal(response, 405, RPC_CODES.invalidRequest, "The event stream is read with GET", origin);
        return events(request, response, url, origin);
      }
      if (method === "GET") {
        response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...cors(origin) });
        response.end("Sandtable's CIP-103 wallet. Give this URL to a dApp as a remote wallet's rpcUrl; it takes JSON-RPC 2.0 requests with POST.\n");
        return;
      }
      if (method !== "POST") return rpcRefusal(response, 405, RPC_CODES.invalidRequest, "JSON-RPC requests are sent with POST", origin);
      return rpc(request, response, { origin, token: bearerOf(request) });
    }
    if (path === TICKET_PATH && method === "POST") return ticket(request, response);
    if (method !== "GET" && method !== "HEAD") {
      response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Method not allowed\n");
      return;
    }
    if (path === APPROVE_PAGE_PATH) return page(response, APPROVE_PAGE);
    if (path === APPROVE_SCRIPT_PATH) {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(APPROVE_SCRIPT);
      return;
    }
    if (path === "/") return page(response, HOME_PAGE);
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found\n");
  }

  let server: Server | null = null;

  return {
    get port() {
      return listeningPort;
    },
    async listen() {
      const created = createServer((request, response) => {
        handle(request, response).catch((error: unknown) => {
          // The message only: a URL may carry a session token.
          log(`wallet endpoint: ${error instanceof Error ? error.message : String(error)}`);
          if (!response.headersSent) rpcRefusal(response, 500, RPC_CODES.internal, "Internal error: Sandtable's log says why", null);
          else response.destroy();
        });
      });
      created.on("connection", (socket: Socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      await new Promise<void>((resolve, reject) => {
        created.once("error", reject);
        created.listen(port, LISTEN_HOST, () => {
          created.off("error", reject);
          resolve();
        });
      });
      listeningPort = (created.address() as AddressInfo).port;
      server = created;
    },
    async close() {
      closing.abort();
      const stopping = server;
      server = null;
      if (stopping === null) return;
      for (const socket of sockets) socket.destroy();
      stopping.closeAllConnections();
      await new Promise<void>((resolve) => stopping.close(() => resolve()));
    },
  };
}
