// The fixture recorder: wraps the `fetch` an adapter uses, passes every request through, and keeps
// each JSON response with the request that produced it. `save` writes them under
// fixtures/<stack-id>/<api>/<name>.json, and `replayFetch` serves them back to adapter tests.
//
// Recordings never hold credentials: request headers are not kept, the host is dropped from URLs,
// values under keys that name a token, secret, or password are replaced, and so is any string shaped
// like a JWT. `save` refuses a recording that still looks like it holds one.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson } from "@sandtable/model";
import { systemClock, type Clock } from "./clock.ts";
import type { FetchLike } from "./control-client.ts";

// The API folders of a stack's fixtures (fixtures/README.md).
export const FIXTURE_APIS = ["ledger-api", "admin-api", "splice"] as const;
export type FixtureApi = (typeof FIXTURE_APIS)[number];

export interface Recording {
  name: string;
  api: FixtureApi;
  request: { method: string; path: string; body: unknown };
  response: { status: number; contentType: string | null; body: unknown };
  recordedAt: string;
}

export const REDACTED = "<redacted>";

const SENSITIVE_KEY = /token|secret|password|passwd|authorization|credential|jwt|private[-_]?key|api[-_]?key|cookie/i;
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/;
const LEFTOVER = /eyJ[\w-]{8,}\.[\w-]{8,}\.|Bearer\s+[\w.-]{8,}/;

// Replaces credentials in a JSON value: values of sensitive keys and strings shaped like a JWT.
export function redact(value: unknown): unknown {
  if (typeof value === "string") return JWT.test(value) ? REDACTED : value;
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) && item !== null && item !== "" ? REDACTED : redact(item)]),
    );
  return value;
}

// The path and query of a URL, with sensitive query parameters replaced.
export function redactPath(url: string): string {
  const parsed = new URL(url, "http://recorded.invalid");
  for (const key of [...parsed.searchParams.keys()]) if (SENSITIVE_KEY.test(key)) parsed.searchParams.set(key, REDACTED);
  return `${parsed.pathname}${parsed.search}`;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/\?.*$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "root"
  );
}

function parseBody(text: string, contentType: string | null): unknown {
  if (text === "") return null;
  if (contentType?.includes("json") || /^[[{"]/.test(text.trim())) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

export class FixtureRecorder {
  readonly recordings: Recording[] = [];
  readonly #fetch: FetchLike;
  readonly #clock: Clock;
  #nextName: string | null = null;

  constructor(options: { fetch: FetchLike; clock?: Clock }) {
    this.#fetch = options.fetch;
    this.#clock = options.clock ?? systemClock;
  }

  // Names the next recording. Without a name, one is made from the method and path.
  name(next: string): this {
    this.#nextName = next;
    return this;
  }

  // A fetch that records what passes through it as fixtures of one API.
  fetchFor(api: FixtureApi): FetchLike {
    return async (input, init) => {
      const response = await this.#fetch(input, init);
      const text = await response.clone().text();
      const contentType = response.headers.get("content-type");
      const method = (init?.method ?? "GET").toUpperCase();
      const requestBody = typeof init?.body === "string" ? parseBody(init.body, "application/json") : init?.body == null ? null : "<binary>";
      const path = redactPath(input);
      const base = this.#nextName ?? `${method.toLowerCase()}-${slug(path)}`;
      this.#nextName = null;
      this.recordings.push({
        name: this.#unique(api, base),
        api,
        request: { method, path, body: redact(requestBody) },
        response: { status: response.status, contentType, body: redact(parseBody(text, contentType)) },
        recordedAt: this.#clock.now().toISOString(),
      });
      return response;
    };
  }

  // Writes each recording to <dir>/<api>/<name>.json and returns the paths written.
  async save(dir: string): Promise<string[]> {
    const written: string[] = [];
    for (const recording of this.recordings) {
      const text = `${JSON.stringify(recording, null, 2)}\n`;
      if (LEFTOVER.test(text)) throw new Error(`recording ${recording.api}/${recording.name} still looks like it holds a credential`);
      await mkdir(join(dir, recording.api), { recursive: true });
      const path = join(dir, recording.api, `${recording.name}.json`);
      await writeFile(path, text);
      written.push(path);
    }
    return written;
  }

  #unique(api: FixtureApi, base: string): string {
    const taken = new Set(this.recordings.filter((recording) => recording.api === api).map((recording) => recording.name));
    if (!taken.has(base)) return base;
    let index = 2;
    while (taken.has(`${base}-${index}`)) index += 1;
    return `${base}-${index}`;
  }
}

// The fixture folder of a stack in this repository: fixtures/<stack-id>.
export function fixturesDir(stack: string): string {
  if (!/^[\w.-]+$/.test(stack)) throw new Error(`not a stack id: ${stack}`);
  return join(import.meta.dirname, "..", "..", "..", "fixtures", stack);
}

// Reads the recordings of a stack's fixture folder, for one API or all of them.
export async function loadRecordings(dir: string, api?: FixtureApi): Promise<Recording[]> {
  const recordings: Recording[] = [];
  for (const folder of api === undefined ? FIXTURE_APIS : [api]) {
    let names: string[];
    try {
      names = (await readdir(join(dir, folder))).filter((name) => name.endsWith(".json")).sort();
    } catch {
      continue;
    }
    for (const name of names) recordings.push(JSON.parse(await readFile(join(dir, folder, name), "utf8")) as Recording);
  }
  return recordings;
}

// A fetch that answers from recordings: the first one with the same method and path, and the same
// request body when several match. A request nothing matches is a mistake in the test, so it throws.
export function replayFetch(recordings: readonly Recording[]): FetchLike {
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = redactPath(input);
    const candidates = recordings.filter((recording) => recording.request.method === method && recording.request.path === path);
    const body = typeof init?.body === "string" ? canonicalJson(redact(parseBody(init.body, "application/json"))) : null;
    const match =
      candidates.length > 1 && body !== null
        ? (candidates.find((recording) => canonicalJson(recording.request.body) === body) ?? candidates[0])
        : candidates[0];
    if (!match)
      throw new Error(
        `no recording for ${method} ${path}. Recorded: ${recordings.map((recording) => `${recording.request.method} ${recording.request.path}`).join(", ")}`,
      );
    const text = typeof match.response.body === "string" ? match.response.body : JSON.stringify(match.response.body);
    return new Response(match.response.status === 204 ? null : text, {
      status: match.response.status,
      headers: match.response.contentType ? { "content-type": match.response.contentType } : {},
    });
  };
}
