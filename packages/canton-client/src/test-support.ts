// For this package's tests: a fetch that replays recorded exchanges from testdata/, and the
// endpoints of a small network. Not exported from the package.

import { readFileSync } from "node:fs";
import type { Endpoint, NodeAccess } from "@sandtable/model";
import { createNodeAccess, type NodeAccessOptions } from "./access.ts";
import type { Exchange } from "./recording.ts";
import type { FetchFn } from "./transport.ts";

export type { Exchange } from "./recording.ts";

// One exchange, stored in testdata/<api>/<name>.json.
export function fixture(name: string): Exchange {
  return JSON.parse(readFileSync(new URL(`./testdata/${name}.json`, import.meta.url), "utf8")) as Exchange;
}

// The JSON body of a fixture's response, for building expectations from it.
export function bodyOf<T = Record<string, unknown>>(name: string): T {
  return fixture(name).response.body as T;
}

export interface SeenRequest {
  method: string;
  url: URL;
  headers: Headers;
  // Parsed JSON for a JSON body, the bytes for a binary one, null for none.
  body: unknown;
}

export interface Replay {
  fetch: FetchFn;
  seen: SeenRequest[];
  // Exchanges no request has used yet.
  unused(): Exchange[];
}

// Answers each request with the first unused exchange of the same method and path. A request with no
// such exchange is refused, as a closed port would be.
export function replay(...exchanges: Exchange[]): Replay {
  const pending = [...exchanges];
  const seen: SeenRequest[] = [];
  const fetch: FetchFn = async (input, init) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    seen.push({ method, url, headers, body: bodyOfRequest(init.body, headers) });
    const index = pending.findIndex((exchange) => exchange.request.method === method && exchange.request.path === url.pathname);
    const exchange = pending[index];
    if (index < 0 || exchange === undefined)
      throw new TypeError("fetch failed", { cause: Object.assign(new Error(`no recorded exchange for ${method} ${url.pathname}`), { code: "ECONNREFUSED" }) });
    pending.splice(index, 1);
    const { status, contentType, body } = exchange.response;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": contentType ?? "application/json" } });
  };
  return { fetch, seen, unused: () => [...pending] };
}

// The body of the index-th request, typed for reading in a test.
export function sentBody<T>(fake: Replay, index = 0): T {
  const seen = fake.seen[index];
  if (!seen) throw new Error(`no request number ${index}`);
  return seen.body as T;
}

function bodyOfRequest(body: RequestInit["body"], headers: Headers): unknown {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return headers.get("content-type") === "application/json" ? JSON.parse(body) : body;
  return body;
}

// A fetch that never connects, the way Node's fetch fails on a closed port.
export const refusingFetch: FetchFn = async () => {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:21175"), { code: "ECONNREFUSED" }) });
};

// A fetch that never answers, until its signal aborts.
export const hangingFetch: FetchFn = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const http = (name: string, port: number, auth: Endpoint["auth"] = "none"): Endpoint => ({ name, address: `http://127.0.0.1:${port}`, protocol: "http", auth });

// The e12 spike network's ports: the sv unit "global" in block 0 at 21000, bank-a in block 1.
export const ENDPOINTS: Readonly<Record<string, Endpoint[]>> = {
  global: [
    http("json-api", 21075, "token"),
    http("validator-api", 21003),
    http("sv-api", 21014),
    http("scan-api", 21012),
    { name: "admin-api", address: "127.0.0.1:21002", protocol: "grpc", auth: "none" },
  ],
  "bank-a": [http("json-api", 21175, "token"), http("validator-api", 21103), { name: "admin-api", address: "127.0.0.1:21102", protocol: "grpc", auth: "none" }],
};

export function accessWith(fetch: FetchFn, options: Partial<NodeAccessOptions> = {}): NodeAccess {
  return createNodeAccess({ endpoints: (unit) => ENDPOINTS[unit] ?? [], svUnit: "global", fetch, ...options });
}

// The claims of a bearer token, without checking its signature.
export function claimsOf(authorization: string | null): Record<string, unknown> {
  const token = authorization?.replace(/^Bearer /, "") ?? "";
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}
