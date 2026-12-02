// One app's gateway (PLAN.md section 18, phase A2): a listener on 127.0.0.1 at the app's port, its
// own origin, apart from Sandtable's UI and its session token. It serves the app's UI files, its
// `/sandtable/app.json`, and proxies `/sandtable/ledger/<unit>/<user>/<path>` to the unit's JSON
// Ledger API with a token for that user. The page never sees a token.
//
// Who may use it:
// - The Host header names the gateway, which blocks DNS rebinding.
// - Under /sandtable/, only a request a browser sends from another web site is refused: an Origin
//   that is not on loopback, or a Sec-Fetch-Site other than same-origin or none. So no web page
//   elsewhere acts as this app's users, nor another app's page, which the browser marks same-site.
//   A dev server on loopback that forwards /sandtable (with Host rewritten to the gateway's) is let
//   through whatever its own origin: the browser took the page and the call for the same origin.
// - Until the person approves the example, everything answers 403. A UI file is served only when
//   its bytes are the ones approved.
//
// WebSockets: the JSON Ledger API takes the token as the subprotocol `jwt.token.<token>` next to
// `daml.ws.auth` (docs.canton.network, JSON Ledger API, "Auth via WebSockets"). The gateway adds
// both, and the Authorization header, and answers the page with only the subprotocol it offered.
//
// The call log (phase A3): every call under /sandtable/ledger/ is recorded once it has an answer,
// passed on or refused, through `recordCall` (calls.ts says what a record holds). Bodies still stream
// both ways: the gateway keeps a copy of a submission's body, and of a submission's or a failure's
// answer, up to BODY_LIMIT bytes, to read the commands, the update id, and the error from.

import {
  request as httpRequest,
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { ApiErrorCode, AppSpec } from "@sandtable/model";
import { APP_JSON_PATH, GATEWAY_PREFIX, LEDGER_PREFIX, NOT_APPROVED_MESSAGE } from "../shared/gateway.ts";
import type { AppCallError, AppJson } from "../shared/types.ts";
import { BODY_LIMIT, commandsOf, decodeBody, errorOf, isSubmission, jsonOf, outcomeOf, textError, type CallRecord } from "./calls.ts";
import { fileInside, realFolder, sha256Hex } from "./files.ts";

export const LISTEN_HOST = "127.0.0.1";

// What a gateway needs to answer, from the apps service. Kept narrow so a test gives its own.
export interface GatewaySource {
  // The app as the spec declares it now, or null when the spec no longer has it.
  app(): AppSpec | null;
  // The app's UI folder, absolute.
  uiRoot(): string | null;
  // Whether the example is approved as it is now. Answered from a cache of at most a second.
  approved(): Promise<boolean>;
  // The sha256 the approval recorded for a file of the UI folder, by its path in the folder.
  approvedFile(path: string): string | undefined;
  // The unit's JSON Ledger API base URL, or why there is none to reach.
  ledger(unit: string): { base: string } | { problem: string };
  // A Ledger API token for the user on the unit.
  token(unit: string, user: string): Promise<string>;
  appJson(): Promise<AppJson>;
  // Records a ledger call in the call log. Absent: calls are not recorded.
  recordCall?(call: CallRecord): void;
  log(message: string): void;
}

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export function contentTypeOf(path: string): string {
  return TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

// Headers that belong to one connection, never forwarded.
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
// What the page's browser sends that the node must not see: its cookies are every 127.0.0.1 port's,
// and the token is the gateway's to add.
const NOT_FORWARDED = new Set(["host", "authorization", "cookie", "origin", "referer", "content-length"]);

function forwardedHeaders(headers: IncomingHttpHeaders, keepLength: boolean): OutgoingHttpHeaders {
  const named = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || named.has(lower) || lower.startsWith("sec-fetch-") || lower.startsWith("proxy-")) continue;
    if (NOT_FORWARDED.has(lower) && !(keepLength && lower === "content-length")) continue;
    out[lower] = value;
  }
  return out;
}

function answeredHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || lower === "set-cookie") continue;
    out[lower] = value;
  }
  return out;
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

// Why a browser request under /sandtable/ is refused, or null to let it through. See the top.
export function crossSiteRefusal(headers: IncomingHttpHeaders, ownOrigins: ReadonlySet<string>): string | null {
  const site = typeof headers["sec-fetch-site"] === "string" ? headers["sec-fetch-site"] : undefined;
  if (site !== undefined && site !== "same-origin" && site !== "none") return `a request from another site (${site}) may not use this app's gateway`;
  const origin = headers.origin;
  if (origin === undefined || ownOrigins.has(origin) || isLoopbackOrigin(origin)) return null;
  return `origin ${origin} may not use this app's gateway`;
}

interface Refusal {
  status: number;
  code: ApiErrorCode;
  message: string;
}

function errorBody(refusal: Refusal): string {
  return JSON.stringify({ error: { code: refusal.code, message: refusal.message } });
}

const NOT_APPROVED_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not approved yet</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem;color:#1f2933}@media(prefers-color-scheme:dark){body{background:#0f1720;color:#e4e9ef}}code{font-size:0.9em}</style></head>
<body><h1 style="font-size:1.25rem;font-weight:600">Not approved yet</h1><p>${NOT_APPROVED_MESSAGE.replace("`sandtable open`", "<code>sandtable open</code>")}</p></body>
</html>
`;

// Keeps up to BODY_LIMIT bytes of a body that streams past.
class BodyCopy {
  readonly #chunks: Buffer[] = [];
  #bytes = 0;
  complete = true;

  add(chunk: Buffer): void {
    if (this.#bytes >= BODY_LIMIT) {
      this.complete = false;
      return;
    }
    const room = BODY_LIMIT - this.#bytes;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (kept.length < chunk.length) this.complete = false;
    this.#chunks.push(kept);
    this.#bytes += kept.length;
  }

  get bytes(): Buffer {
    return Buffer.concat(this.#chunks);
  }
}

// One ledger call on its way through: what is known when it arrives, recorded once when it ends.
interface CallTracker {
  // The unit, the user, and the path below them, as the request names them.
  readonly unit: string;
  readonly user: string;
  readonly path: string;
  finish(fields: Partial<Pick<CallRecord, "status" | "commands" | "updateId" | "offset" | "error">>): void;
}

function decodedOr(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function trackCall(source: GatewaySource, method: string, pathname: string, websocket: boolean): CallTracker {
  const started = Date.now();
  const at = new Date(started).toISOString();
  const parts = pathname.slice(LEDGER_PREFIX.length).split("/");
  const unit = decodedOr(parts[0] ?? "").slice(0, 200);
  const user = decodedOr(parts[1] ?? "").slice(0, 200);
  const path = `/${parts.slice(2).join("/")}`.slice(0, 2000);
  let done = false;
  return {
    unit,
    user,
    path,
    finish(fields) {
      if (done || source.recordCall === undefined) return;
      done = true;
      source.recordCall({
        at,
        user,
        unit,
        method,
        path,
        websocket,
        status: fields.status ?? null,
        durationMs: Date.now() - started,
        commands: fields.commands ?? null,
        updateId: fields.updateId ?? null,
        offset: fields.offset ?? null,
        error: fields.error ?? null,
      });
    },
  };
}

function gatewayError(refusal: { code: ApiErrorCode; message: string }): AppCallError {
  return { source: "gateway", code: refusal.code, message: refusal.message };
}

export interface Gateway {
  readonly port: number;
  // Resolves once it listens. Rejects when it cannot, such as on a port another program holds.
  listen(): Promise<void>;
  close(): Promise<void>;
}

export function createGateway(port: number, source: GatewaySource): Gateway {
  let listeningPort = port;
  const sockets = new Set<Socket>();
  const hosts = (): Set<string> => new Set([`127.0.0.1:${listeningPort}`, `localhost:${listeningPort}`]);
  const origins = (): Set<string> => new Set([`http://127.0.0.1:${listeningPort}`, `http://localhost:${listeningPort}`]);

  const sendJson = (response: ServerResponse, status: number, body: string): void => {
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    response.end(body);
  };
  const refuse = (response: ServerResponse, refusal: Refusal): void => sendJson(response, refusal.status, errorBody(refusal));
  const sendText = (response: ServerResponse, status: number, type: string, body: string | Buffer, head: boolean): void => {
    response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    response.end(head ? undefined : body);
  };

  // Where a ledger path goes: the unit and the user, checked against what the app declares.
  function ledgerTarget(app: AppSpec, pathname: string): { unit: string; user: string; rest: string } | Refusal {
    const parts = pathname.slice(LEDGER_PREFIX.length).split("/");
    let unit: string;
    let user: string;
    try {
      unit = decodeURIComponent(parts[0] ?? "");
      user = decodeURIComponent(parts[1] ?? "");
    } catch {
      return { status: 400, code: "invalid-request", message: "the unit or the user in the path is not valid percent-encoding" };
    }
    if (unit === "" || user === "")
      return {
        status: 404,
        code: "not-found",
        message: `ledger calls go to ${LEDGER_PREFIX}<unit>/<user>/<path>, such as ${LEDGER_PREFIX}${app.on[0] ?? "bank-a"}/${app.users[0] ?? "alice-app"}/v2/state/ledger-end`,
      };
    if (!app.on.includes(unit))
      return { status: 404, code: "not-found", message: `app ${app.id} does not reach unit ${unit}. Its units: ${app.on.join(", ")}` };
    if (!app.users.includes(user))
      return { status: 403, code: "forbidden", message: `app ${app.id} may not act as user ${user}. The users it declares: ${app.users.join(", ") || "none"}` };
    return { unit, user, rest: `/${parts.slice(2).join("/")}` };
  }

  async function upstreamFor(target: { unit: string; user: string; rest: string }, search: string): Promise<{ url: URL; token: string } | Refusal> {
    const ledger = source.ledger(target.unit);
    if ("problem" in ledger) return { status: 502, code: "node-unreachable", message: ledger.problem };
    let token: string;
    try {
      token = await source.token(target.unit, target.user);
    } catch (error) {
      return {
        status: 502,
        code: "node-unreachable",
        message: `no token for ${target.user} on ${target.unit}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const base = new URL(ledger.base);
    const url = new URL(`${base.pathname.replace(/\/$/, "")}${target.rest}${search}`, base);
    return { url, token };
  }

  function unreachable(unit: string, base: string, error: unknown): Refusal {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const why = code === "ECONNREFUSED" ? "nothing listens there" : error instanceof Error ? error.message : String(error);
    return {
      status: 502,
      code: "node-unreachable",
      message: `${unit}'s JSON Ledger API at ${base} does not answer: ${why}. Is ${unit} running? Sandtable's Network screen shows it`,
    };
  }

  // A refusal of a ledger call, recorded in the call log.
  const refuseCall = (response: ServerResponse, call: CallTracker, refusal: Refusal): void => {
    call.finish({ status: refusal.status, error: gatewayError(refusal) });
    refuse(response, refusal);
  };

  async function proxy(request: IncomingMessage, response: ServerResponse, app: AppSpec, url: URL, call: CallTracker): Promise<void> {
    const target = ledgerTarget(app, url.pathname);
    if ("status" in target) return refuseCall(response, call, target);
    const upstream = await upstreamFor(target, url.search);
    if ("status" in upstream) return refuseCall(response, call, upstream);
    const method = request.method ?? "GET";
    const submission = isSubmission(method, target.rest);
    const sent = submission ? new BodyCopy() : null;
    if (sent !== null) request.on("data", (chunk: Buffer) => sent.add(chunk));
    const commands = (): CallRecord["commands"] => (sent === null ? null : commandsOf(jsonOf(sent.bytes, sent.complete)));
    const headers = forwardedHeaders(request.headers, true);
    headers["host"] = upstream.url.host;
    headers["authorization"] = `Bearer ${upstream.token}`;
    let status: number | null = null;
    let answered: { copy: BodyCopy | null; encoding: string | undefined } | null = null;
    // Whether the request's body has all been handed to the node, and whether the node's answer
    // has ended: a node that refuses a body past its size limit answers and resets the connection
    // while the body is still being sent (E15).
    let bodySent = false;
    let answerEnded = false;
    const outgoing = httpRequest(
      {
        hostname: upstream.url.hostname,
        port: upstream.url.port,
        method,
        path: `${upstream.url.pathname}${upstream.url.search}`,
        headers,
      },
      (answer) => {
        status = answer.statusCode ?? 502;
        const copy = submission || status >= 400 ? new BodyCopy() : null;
        answered = { copy, encoding: typeof answer.headers["content-encoding"] === "string" ? answer.headers["content-encoding"] : undefined };
        if (copy !== null) answer.on("data", (chunk: Buffer) => copy.add(chunk));
        response.writeHead(status, answer.statusMessage, answeredHeaders(answer.headers));
        answer.on("end", () => (answerEnded = true));
        answer.pipe(response);
        answer.on("error", () => response.destroy());
      },
    );
    outgoing.on("finish", () => (bodySent = true));
    outgoing.on("error", (error) => {
      // The node answered in full, then reset the connection while the body was still on its way:
      // the page gets that answer as it is.
      if (answerEnded) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const where = `${upstream.url.protocol}//${upstream.url.host}`;
      const reset = (error as NodeJS.ErrnoException).code;
      const refusal: Refusal =
        !bodySent && (reset === "ECONNRESET" || reset === "EPIPE")
          ? {
              status: 413,
              code: "node-refused",
              message: `${target.unit}'s JSON Ledger API at ${where} closed the connection before it read the whole request body, as it does with a body past its size limit (10 MiB unless its configuration says otherwise). Send less in one request`,
            }
          : unreachable(target.unit, where, error);
      call.finish({ status: refusal.status, commands: commands(), error: gatewayError(refusal) });
      refuse(response, refusal);
    });
    // A page that goes away stops the call it made, streams included. Either way, the call is
    // recorded once its answer has ended.
    response.on("close", () => {
      if (!response.writableFinished) outgoing.destroy();
      if (status === null) {
        call.finish({ commands: commands(), error: { source: "gateway", code: "closed", message: "the page went away before the node answered" } });
        return;
      }
      const copy = answered?.copy ?? null;
      const body = copy === null ? null : decodeBody(copy.bytes, answered?.encoding);
      const json = jsonOf(body, copy?.complete ?? false);
      if (status >= 400) {
        call.finish({ status, commands: commands(), error: errorOf(json) ?? textError(status, body, copy?.complete ?? false) });
        return;
      }
      call.finish({ status, commands: commands(), ...(submission ? outcomeOf(json) : {}) });
    });
    request.pipe(outgoing);
  }

  async function serveFile(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    const head = request.method === "HEAD";
    if (request.method !== "GET" && !head) return sendText(response, 405, "text/plain; charset=utf-8", "Method not allowed\n", false);
    const root = source.uiRoot();
    const real = root === null ? null : await realFolder(root);
    if (real === null) return sendText(response, 404, "text/plain; charset=utf-8", "The app's UI folder is missing\n", head);
    let relative: string;
    try {
      relative = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      return sendText(response, 400, "text/plain; charset=utf-8", "Bad path\n", head);
    }
    const parts = relative.split("/").filter((part) => part !== "" && part !== ".");
    if (parts.some((part) => part === ".." || part.includes("\0") || part.includes("\\")))
      return sendText(response, 404, "text/plain; charset=utf-8", "Not found\n", head);
    const asked = parts.join("/");
    let path = asked === "" ? "index.html" : asked;
    let file = await fileInside(real, path);
    // A folder's own index.html, then the app's for a path without an extension: a single-page app
    // routes it itself.
    if (file === null && asked !== "") {
      const index = await fileInside(real, `${asked}/index.html`);
      if (index !== null) {
        file = index;
        path = `${asked}/index.html`;
      } else if (extname(asked) === "") {
        file = await fileInside(real, "index.html");
        path = "index.html";
      }
    }
    if (file === null) return sendText(response, 404, "text/plain; charset=utf-8", "Not found\n", head);
    const bytes = await readFile(file);
    if (source.approvedFile(path) !== sha256Hex(bytes)) {
      source.log(`not serving ${path}: it is not the file that was approved`);
      return sendText(response, 403, "text/html; charset=utf-8", NOT_APPROVED_HTML, head);
    }
    sendText(response, 200, contentTypeOf(path), bytes, head);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!hosts().has(request.headers.host ?? "")) return sendText(response, 403, "text/plain; charset=utf-8", "Not this gateway's host\n", false);
    const url = new URL(request.url ?? "/", `http://${LISTEN_HOST}:${listeningPort}`);
    const gatewayPath = url.pathname === "/sandtable" || url.pathname.startsWith(GATEWAY_PREFIX);
    const call = url.pathname.startsWith(LEDGER_PREFIX) ? trackCall(source, request.method ?? "GET", url.pathname, false) : null;
    const refuseHere = (refusal: Refusal): void => (call === null ? refuse(response, refusal) : refuseCall(response, call, refusal));
    if (gatewayPath) {
      const crossSite = crossSiteRefusal(request.headers, origins());
      if (crossSite !== null) return refuseHere({ status: 403, code: "forbidden-origin", message: crossSite });
    }
    const app = source.app();
    if (app === null) {
      if (gatewayPath) return refuseHere({ status: 404, code: "not-found", message: "the spec no longer has this app" });
      return sendText(response, 404, "text/plain; charset=utf-8", "The spec no longer has this app\n", false);
    }
    if (!(await source.approved())) {
      if (gatewayPath) return refuseHere({ status: 403, code: "forbidden", message: NOT_APPROVED_MESSAGE });
      return sendText(response, 403, "text/html; charset=utf-8", NOT_APPROVED_HTML, request.method === "HEAD");
    }
    if (!gatewayPath) return serveFile(request, response, url.pathname);
    if (url.pathname === APP_JSON_PATH) {
      if (request.method !== "GET" && request.method !== "HEAD")
        return refuse(response, { status: 405, code: "invalid-request", message: "app.json is read with GET" });
      try {
        return sendJson(response, 200, JSON.stringify(await source.appJson()));
      } catch (error) {
        return refuse(response, {
          status: 503,
          code: "internal",
          message: `app.json cannot be made now: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    if (call !== null) return proxy(request, response, app, url, call);
    return refuse(response, {
      status: 404,
      code: "not-found",
      message: `no gateway path ${url.pathname}. The gateway answers ${APP_JSON_PATH} and ${LEDGER_PREFIX}<unit>/<user>/<path>`,
    });
  }

  // An upgrade refused or failed before it reached the node: a plain HTTP answer, then the socket closes.
  function refuseUpgrade(socket: Socket, refusal: Refusal): void {
    const body = errorBody(refusal);
    socket.end(
      `HTTP/1.1 ${refusal.status} ${refusal.code}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    );
  }

  async function upgrade(request: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    socket.on("error", () => socket.destroy());
    if (!hosts().has(request.headers.host ?? "")) return refuseUpgrade(socket, { status: 403, code: "forbidden-origin", message: "not this gateway's host" });
    const url = new URL(request.url ?? "/", `http://${LISTEN_HOST}:${listeningPort}`);
    if (!url.pathname.startsWith(LEDGER_PREFIX))
      return refuseUpgrade(socket, { status: 404, code: "not-found", message: `only ${LEDGER_PREFIX} takes WebSockets` });
    const call = trackCall(source, request.method ?? "GET", url.pathname, true);
    const refuseHere = (refusal: Refusal): void => {
      call.finish({ status: refusal.status, error: gatewayError(refusal) });
      refuseUpgrade(socket, refusal);
    };
    const crossSite = crossSiteRefusal(request.headers, origins());
    if (crossSite !== null) return refuseHere({ status: 403, code: "forbidden-origin", message: crossSite });
    const app = source.app();
    if (app === null) return refuseHere({ status: 404, code: "not-found", message: "the spec no longer has this app" });
    if (!(await source.approved())) return refuseHere({ status: 403, code: "forbidden", message: NOT_APPROVED_MESSAGE });
    const target = ledgerTarget(app, url.pathname);
    if ("status" in target) return refuseHere(target);
    const upstream = await upstreamFor(target, url.search);
    if ("status" in upstream) return refuseHere(upstream);

    // The page's subprotocols, without any token it tried to send, plus the two the node needs.
    const offered = String(request.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "" && !item.startsWith("jwt.token."));
    const protocols = [...offered, ...(offered.includes("daml.ws.auth") ? [] : ["daml.ws.auth"]), `jwt.token.${upstream.token}`];
    const headers = forwardedHeaders(request.headers, false);
    delete headers["sec-websocket-protocol"];
    headers["host"] = upstream.url.host;
    headers["authorization"] = `Bearer ${upstream.token}`;
    headers["connection"] = "Upgrade";
    headers["upgrade"] = String(request.headers.upgrade ?? "websocket");
    headers["sec-websocket-protocol"] = protocols.join(", ");

    const outgoing = httpRequest({
      hostname: upstream.url.hostname,
      port: upstream.url.port,
      method: "GET",
      path: `${upstream.url.pathname}${upstream.url.search}`,
      headers,
    });
    outgoing.on("upgrade", (answer: IncomingMessage, nodeSocket: Socket, nodeHead: Buffer) => {
      call.finish({ status: 101 });
      const lines = [`HTTP/1.1 101 ${answer.statusMessage ?? "Switching Protocols"}`];
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value === undefined) continue;
        const lower = name.toLowerCase();
        // Only a subprotocol the page offered: a browser fails a handshake that names another.
        if (lower === "sec-websocket-protocol") {
          if (offered.includes(String(value))) lines.push(`${name}: ${String(value)}`);
          continue;
        }
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (nodeHead.length > 0) socket.write(nodeHead);
      if (head.length > 0) nodeSocket.write(head);
      nodeSocket.on("error", () => socket.destroy());
      socket.on("close", () => nodeSocket.destroy());
      nodeSocket.on("close", () => socket.destroy());
      nodeSocket.pipe(socket);
      socket.pipe(nodeSocket);
    });
    outgoing.on("response", (answer) => {
      // The node refused the upgrade: its answer goes to the page as it is.
      const refused = answer.statusCode ?? 502;
      const copy = new BodyCopy();
      answer.on("data", (chunk: Buffer) => copy.add(chunk));
      answer.on("end", () => {
        const body = decodeBody(copy.bytes, typeof answer.headers["content-encoding"] === "string" ? answer.headers["content-encoding"] : undefined);
        call.finish({ status: refused, error: errorOf(jsonOf(body, copy.complete)) ?? textError(refused, body, copy.complete) });
      });
      const lines = [`HTTP/1.1 ${refused} ${answer.statusMessage ?? ""}`];
      for (const [name, value] of Object.entries(answeredHeaders(answer.headers))) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${String(item)}`);
      }
      lines.push("connection: close");
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      answer.pipe(socket);
    });
    outgoing.on("error", (error) => {
      const refusal = unreachable(target.unit, `${upstream.url.protocol}//${upstream.url.host}`, error);
      call.finish({ status: 502, error: gatewayError(refusal) });
      if (!socket.destroyed) refuseUpgrade(socket, refusal);
    });
    outgoing.end();
  }

  let server: Server | null = null;

  return {
    get port() {
      return listeningPort;
    },
    async listen() {
      const created = createServer((request, response) => {
        handle(request, response).catch((error: unknown) => {
          source.log(`gateway on ${listeningPort}: ${error instanceof Error ? error.message : String(error)}`);
          if (!response.headersSent) refuse(response, { status: 500, code: "internal", message: "the gateway failed; Sandtable's log says why" });
          else response.destroy();
        });
      });
      created.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => {
        upgrade(request, socket, head).catch((error: unknown) => {
          source.log(`gateway on ${listeningPort}: ${error instanceof Error ? error.message : String(error)}`);
          socket.destroy();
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
      const closing = server;
      server = null;
      if (closing === null) return;
      // Upgraded sockets are no longer the server's connections: they are closed here too.
      for (const socket of sockets) socket.destroy();
      closing.closeAllConnections();
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    },
  };
}
