// The format of recorded HTTP exchanges in testdata/, and a fetch that records them. Used by the tests
// and by scripts/record-testdata.ts. Not exported from the package.

import type { FetchFn } from "./transport.ts";

// One request and the answer to it. `query` and `body` record what was sent; replaying matches only
// the method and the path. Headers are never stored, so no token is.
export interface Exchange {
  request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
  response: { status: number; contentType?: string; body: unknown };
}

// Wraps a fetch so that every exchange through it is kept, in order. A request body that is not
// JSON, such as a DAR, is not kept.
export function recordingFetch(inner: FetchFn): { fetch: FetchFn; exchanges: Exchange[] } {
  const exchanges: Exchange[] = [];
  const fetch: FetchFn = async (input, init) => {
    const url = new URL(input);
    const request: Exchange["request"] = { method: init.method ?? "GET", path: url.pathname };
    if (url.search !== "") request.query = Object.fromEntries(url.searchParams);
    if (typeof init.body === "string") request.body = parseOr(init.body, init.body);
    const response = await inner(input, init);
    const text = await response.text();
    const contentType = response.headers.get("content-type");
    const body = contentType?.includes("json") ? parseOr(text, text) : text;
    exchanges.push({ request, response: { status: response.status, ...(contentType === null ? {} : { contentType }), body } });
    return new Response(text, { status: response.status, headers: response.headers });
  };
  return { fetch, exchanges };
}

function parseOr(text: string, fallback: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
