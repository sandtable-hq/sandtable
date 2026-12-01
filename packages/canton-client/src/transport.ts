// JSON over HTTP with `fetch`: one request, a timeout, and cancellation. Every failure to get an
// answer becomes a NodeError with reason "unreachable". Turning an answer into a result or an error
// is the caller's job (errors.ts).

import { NodeError } from "@sandtable/model";

// The subset of `fetch` the client uses. Tests pass a fake that replays recorded responses.
export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

export interface TransportOptions {
  fetch: FetchFn;
  // How long one request may take, from sending it to reading the whole body.
  timeoutMs: number;
  // Cancels every request made with these options. A cancelled request rejects with the signal's
  // reason as it is, not with a NodeError: cancelling is not a failure of the node.
  signal?: AbortSignal | undefined;
}

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export type HttpBody = { json: unknown } | { bytes: Uint8Array; contentType: string };

export interface HttpRequest {
  method: HttpMethod;
  // Where the API is served, such as http://127.0.0.1:21175. A path in it is kept.
  base: string;
  // Starts with "/".
  path: string;
  query?: readonly (readonly [string, string])[];
  headers?: Readonly<Record<string, string>>;
  body?: HttpBody;
  // Overrides TransportOptions.timeoutMs for this request.
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  contentType: string | null;
  text: string;
  // "GET /v2/parties", for messages.
  what: string;
}

export function urlOf(base: string, path: string, query: readonly (readonly [string, string])[] = []): URL {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  for (const [name, value] of query) url.searchParams.append(name, value);
  return url;
}

// Sends one request and reads the whole response body as text. Rejects with NodeError "unreachable"
// when no answer arrives: connection refused, a reset, a DNS failure, or the timeout.
export async function send(options: TransportOptions, request: HttpRequest): Promise<HttpResponse> {
  options.signal?.throwIfAborted();
  const what = `${request.method} ${request.path}`;
  const url = urlOf(request.base, request.path, request.query);
  const timeoutMs = request.timeoutMs ?? options.timeoutMs;
  // A timer of our own rather than AbortSignal.timeout, whose timer does not keep Node running: a
  // CLI waiting on a request must not exit before the request ends.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;

  // No Accept header: some endpoints answer text, such as /readyz and the onboarding secret, and the
  // servers decide the content type themselves.
  const headers: Record<string, string> = { ...request.headers };
  let body: string | Uint8Array | undefined;
  if (request.body && "json" in request.body) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(request.body.json);
  } else if (request.body) {
    headers["Content-Type"] = request.body.contentType;
    body = request.body.bytes;
  }

  try {
    const response = await options.fetch(url.toString(), { method: request.method, headers, body: body ?? null, signal });
    const text = await response.text();
    return { status: response.status, contentType: response.headers.get("content-type"), text, what };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.signal.aborted) throw new NodeError("unreachable", `${what} on ${url.host}: no answer within ${timeoutMs} ms`, "TIMEOUT");
    throw new NodeError("unreachable", `${what} on ${url.host}: ${describe(error)}`, systemCode(error));
  } finally {
    clearTimeout(timer);
  }
}

// Node's fetch rejects with TypeError("fetch failed") and puts the system error, such as
// ECONNREFUSED, in `cause`.
function systemCode(error: unknown): string | null {
  for (let current: unknown = error, depth = 0; current !== null && typeof current === "object" && depth < 4; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}
