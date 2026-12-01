// HTTP, gRPC, and polling helpers shared by experiments E17, E18, and E19 (PLAN.md section 18, phase
// A0). Plain functions with no Docker in them, so their tests run in `npm test`.
//
// Tokens are passed in and sent as headers only. Nothing here logs, and `brief` redacts what it
// returns, so an answer can go into a finding's evidence.

import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as http2Connect, constants as h2 } from "node:http2";
import type { AddressInfo } from "node:net";
import { redact } from "../harness/findings.ts";

export interface HttpAnswer {
  // 0 when nothing answered; `text` then says why.
  status: number;
  text: string;
  // The body parsed as JSON, or null when it is not JSON.
  json: unknown;
  contentType: string;
  // Response headers, lowercase names. Only the CORS headers and the content type are ever recorded.
  headers: Record<string, string>;
  ms: number;
}

export interface HttpOptions {
  method?: string;
  // Sent as `Authorization: Bearer <token>`. Never logged.
  token?: string | null;
  // Sent as JSON.
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

// One HTTP call. Never throws for an HTTP or network failure: an experiment records a refusal as an
// answer.
export async function http(url: string, options: HttpOptions = {}): Promise<HttpAnswer> {
  const started = Date.now();
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] ??= "application/json";
    body = JSON.stringify(options.body);
  }
  try {
    const response = await fetch(url, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      json: parseJson(text),
      contentType: response.headers.get("content-type") ?? "",
      headers: Object.fromEntries(response.headers.entries()),
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 0,
      text: `no answer: ${error instanceof Error ? error.message : String(error)}`,
      json: null,
      contentType: "",
      headers: {},
      ms: Date.now() - started,
    };
  }
}

// A GET with a chosen Host header, for a server that routes by host name. fetch() may not set Host, so
// this uses node:http.
export function getWithHost(url: string, host: string, timeoutMs = 15_000): Promise<HttpAnswer> {
  const started = Date.now();
  const target = new URL(url);
  return new Promise((resolve) => {
    const req = httpRequest(
      { host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: "GET", headers: { host }, timeout: timeoutMs },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => {
          const headers = Object.fromEntries(
            Object.entries(response.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : (value ?? "")]),
          );
          resolve({
            status: response.statusCode ?? 0,
            text,
            json: parseJson(text),
            contentType: headers["content-type"] ?? "",
            headers,
            ms: Date.now() - started,
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`no answer within ${timeoutMs} ms`)));
    req.on("error", (error) => resolve({ status: 0, text: `no answer: ${error.message}`, json: null, contentType: "", headers: {}, ms: Date.now() - started }));
    req.end();
  });
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// "200 {...}", shortened and redacted, for a finding's evidence.
export function brief(answer: Pick<HttpAnswer, "status" | "text">, max = 300): string {
  const text = answer.text.replace(/\s+/g, " ").trim();
  return redact(`${answer.status} ${text.length > max ? `${text.slice(0, max)}...` : text}`);
}

// A field of a JSON object, or undefined when the value is not an object.
export function field(value: unknown, name: string): unknown {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[name] : undefined;
}

export function stringField(value: unknown, name: string): string | null {
  const found = field(value, name);
  return typeof found === "string" ? found : null;
}

// Polls until `check` returns a value or the time is up. Never throws: the last error, if any, is
// returned, so a "no" can be recorded with what was seen last.
export async function poll<T>(
  check: () => Promise<T | undefined>,
  options: { timeoutMs: number; intervalMs?: number },
): Promise<{ value: T | undefined; ms: number; lastError: string | null }> {
  const started = Date.now();
  let lastError: string | null = null;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined) return { value, ms: Date.now() - started, lastError };
    } catch (error) {
      lastError = redact(error instanceof Error ? error.message : String(error));
    }
    if (Date.now() - started >= options.timeoutMs) return { value: undefined, ms: Date.now() - started, lastError };
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 2000));
  }
}

// ---- A same-origin proxy -------------------------------------------------------------------------

// Where requests whose path starts with `prefix` go. `host` replaces the Host header, for a server
// that routes by host name (upstream's nginx serves the wallet UI for Host wallet.localhost).
export interface ProxyRoute {
  prefix: string;
  // An origin, such as http://127.0.0.1:36103.
  target: string;
  host?: string;
}

export interface RunningProxy {
  origin: string;
  // Which route each request took, in order: method, path, and the target origin. No headers.
  seen: { method: string; path: string; target: string }[];
  close(): Promise<void>;
}

// Whether a request path is under a prefix: "/api/validator" covers "/api/validator",
// "/api/validator/v0/..." and "/api/validator?x", not "/api/validators".
export function underPrefix(prefix: string, path: string): boolean {
  if (path === prefix || path.startsWith(`${prefix}?`)) return true;
  return path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

// Picks the route for a path: the longest matching prefix, or the fallback.
export function routeFor(routes: readonly ProxyRoute[], fallback: ProxyRoute, path: string): ProxyRoute {
  let best: ProxyRoute | null = null;
  for (const route of routes) {
    if (underPrefix(route.prefix, path) && (best === null || route.prefix.length > best.prefix.length)) best = route;
  }
  return best ?? fallback;
}

// Serves one origin on 127.0.0.1 that sends each request to a route's target, path unchanged. This is
// what a browser needs for a UI whose API is on its own origin: the wallet UI calls
// `<its origin>/api/validator` (cluster/images/wallet-web-ui/config.js at the pinned Splice tag).
export async function startProxy(routes: readonly ProxyRoute[], fallback: ProxyRoute): Promise<RunningProxy> {
  const seen: RunningProxy["seen"] = [];
  const server: Server = createServer((incoming: IncomingMessage, outgoing: ServerResponse) => {
    const path = incoming.url ?? "/";
    const route = routeFor(routes, fallback, path);
    seen.push({ method: incoming.method ?? "GET", path: path.split("?")[0] ?? path, target: route.target });
    const target = new URL(route.target);
    const headers = { ...incoming.headers, host: route.host ?? target.host };
    delete headers.connection;
    const forward = httpRequest({ host: target.hostname, port: target.port, method: incoming.method, path, headers }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    });
    forward.on("error", (error) => {
      if (!outgoing.headersSent) outgoing.writeHead(502, { "content-type": "text/plain" });
      outgoing.end(`proxy: ${error.message}`);
    });
    incoming.pipe(forward);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// ---- gRPC without generated code ------------------------------------------------------------------

export interface GrpcAnswer {
  // The grpc-status of the answer, from its trailers or a trailers-only answer. Null when none came.
  grpcStatus: number | null;
  grpcMessage: string | null;
  httpStatus: number | null;
  // Bytes of the response message, without the five-byte frame header.
  messageBytes: number;
  error: string | null;
  ms: number;
}

// gRPC status codes this code names (grpc/doc/statuscodes.md).
export const GRPC_STATUS = { ok: 0, unimplemented: 12, unavailable: 14, unauthenticated: 16, permissionDenied: 7 } as const;

// The gRPC frame of an empty protobuf message: not compressed, length 0.
export const EMPTY_GRPC_FRAME = Buffer.alloc(5);

// One unary gRPC call whose request message is empty, over plaintext HTTP/2. Enough to ask whether a
// gRPC Ledger API answers and accepts a token, with methods whose request has no required field, such
// as com.daml.ledger.api.v2.VersionService/GetLedgerApiVersion and StateService/GetLedgerEnd
// (ledger-api protos of the pinned stack). Never throws.
export function grpcEmptyCall(address: string, path: string, token: string | null, timeoutMs = 15_000): Promise<GrpcAnswer> {
  const started = Date.now();
  return new Promise<GrpcAnswer>((resolve) => {
    let settled = false;
    let httpStatus: number | null = null;
    let grpcStatus: number | null = null;
    let grpcMessage: string | null = null;
    let bytes = 0;
    const session = http2Connect(`http://${address}`);
    const finish = (error: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.close();
      resolve({ grpcStatus, grpcMessage, httpStatus, messageBytes: Math.max(0, bytes - 5), error, ms: Date.now() - started });
    };
    const timer = setTimeout(() => {
      session.destroy();
      finish(`no answer within ${timeoutMs} ms`);
    }, timeoutMs);
    session.on("error", (error) => finish(error.message));
    const readStatus = (headers: Record<string, unknown>): void => {
      const status = headers["grpc-status"];
      if (status !== undefined) grpcStatus = Number(status);
      const message = headers["grpc-message"];
      if (typeof message === "string") grpcMessage = redact(decodeURIComponent(message));
    };
    const headers: Record<string, string> = {
      [h2.HTTP2_HEADER_METHOD]: "POST",
      [h2.HTTP2_HEADER_PATH]: path,
      [h2.HTTP2_HEADER_CONTENT_TYPE]: "application/grpc",
      te: "trailers",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const stream = session.request(headers);
    stream.on("response", (response) => {
      httpStatus = Number(response[h2.HTTP2_HEADER_STATUS] ?? 0);
      readStatus(response);
    });
    stream.on("trailers", (trailers) => readStatus(trailers));
    stream.on("data", (chunk: Buffer) => (bytes += chunk.length));
    stream.on("end", () => finish(null));
    stream.on("close", () => finish(null));
    stream.on("error", (error) => finish(error.message));
    stream.end(EMPTY_GRPC_FRAME);
  });
}

// ---- Tokens ---------------------------------------------------------------------------------------

// What a JWT says about itself, without its signature or subject value: the algorithm, the claim
// names, and the audience. For evidence that two tokens have the same shape.
export function jwtShape(token: string): { alg: string | null; claims: string[]; aud: string | null } | null {
  const [header, payload] = token.split(".");
  if (header === undefined || payload === undefined) return null;
  const decode = (part: string): unknown => parseJson(Buffer.from(part, "base64url").toString("utf8"));
  const head = decode(header);
  const claims = decode(payload);
  if (claims === null || typeof claims !== "object") return null;
  const aud = field(claims, "aud");
  return { alg: stringField(head, "alg"), claims: Object.keys(claims).sort(), aud: typeof aud === "string" ? aud : Array.isArray(aud) ? aud.join(",") : null };
}

// A unique id per run, so a second run on the same network makes new commands and users.
export function runId(): string {
  return Date.now().toString(36);
}

// ---- Answers ----------------------------------------------------------------------------------

// What one test of an experiment records (e2e/harness/findings.ts): a sentence or two, whether the run
// answered the question, and small evidence.
export interface QuestionResult {
  answer: string;
  resolved: boolean;
  evidence?: unknown;
}

// The finding for a question whose test failed before it could answer.
export function couldNotAnswer(error: unknown, evidence?: unknown): QuestionResult {
  const message = redact(error instanceof Error ? error.message : String(error));
  return { answer: `The run could not answer this: ${message}`, resolved: false, ...(evidence === undefined ? {} : { evidence }) };
}

// "12.3 s".
export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
