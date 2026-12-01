// A typed client for the daemon's control API (packages/model/src/api.ts), for tests and the
// qualification suites. It sends the session token in the Authorization header on every request,
// the event stream included, and turns error bodies into ControlApiError.

import { EVENTS_PATH, TOKEN_HEADER, pathOf, tokenHeaderValue, type RouteDef } from "@sandtable/model";
import { SseParser } from "./sse.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ControlApiError extends Error {
  readonly status: number;
  // A code from API_ERROR_CODES, or "http-<status>" when the body is not an error body.
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details: unknown = undefined) {
    super(message);
    this.name = "ControlApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ControlClientOptions {
  // Such as "http://127.0.0.1:4600".
  baseUrl: string;
  // Null sends no Authorization header.
  token: string | null;
  fetch?: FetchLike;
  // Sent as the Origin header, as a browser on that origin would.
  origin?: string;
}

export interface CallInput<Params, Body> {
  params?: Params;
  body?: Body;
  query?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ControlEvent {
  topic: string;
  data: unknown;
  id: string;
}

export interface ControlClient {
  readonly baseUrl: string;
  call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input?: CallInput<Params, Body>): Promise<Response>;
  // Opens the event stream and resolves once the server has answered. The messages then arrive
  // until the signal aborts or the server ends the stream.
  openEvents(signal?: AbortSignal): Promise<AsyncGenerator<ControlEvent>>;
  // A raw request with the token, for testing what the server does with odd requests.
  request(method: string, path: string, init?: { body?: string; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>;
}

export function createControlClient(options: ControlClientOptions): ControlClient {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const headers = (extra: Record<string, string> = {}): Record<string, string> => {
    const out: Record<string, string> = { Accept: "application/json", ...extra };
    if (options.token !== null) out[TOKEN_HEADER] = tokenHeaderValue(options.token);
    if (options.origin !== undefined) out.Origin = options.origin;
    return out;
  };

  const request: ControlClient["request"] = (method, path, init = {}) =>
    doFetch(`${options.baseUrl}${path}`, {
      method,
      headers: headers(init.headers),
      ...(init.body !== undefined ? { body: init.body } : {}),
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
    });

  return {
    baseUrl: options.baseUrl,
    request,

    async call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body> = {}): Promise<Response> {
      const query = input.query && Object.keys(input.query).length > 0 ? `?${new URLSearchParams(input.query).toString()}` : "";
      const path = pathOf(route, (input.params ?? {}) as Record<string, string>) + query;
      const response = await request(route.method, path, {
        ...(input.body !== undefined ? { body: JSON.stringify(input.body), headers: { "Content-Type": "application/json" } } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });
      if (!response.ok) throw await toError(response);
      if (response.status === 204) return undefined as Response;
      return (await response.json()) as Response;
    },

    async openEvents(signal?: AbortSignal): Promise<AsyncGenerator<ControlEvent>> {
      const response = await request("GET", EVENTS_PATH, { headers: { Accept: "text/event-stream" }, ...(signal !== undefined ? { signal } : {}) });
      if (!response.ok) throw await toError(response);
      if (!response.body) throw new ControlApiError(response.status, "internal", "the event stream has no body");
      return readEvents(response.body, signal);
    },
  };
}

async function* readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal | undefined): AsyncGenerator<ControlEvent> {
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = body.getReader();
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (signal?.aborted) return;
        throw error;
      }
      if (chunk.done) return;
      for (const message of parser.push(decoder.decode(chunk.value, { stream: true }))) {
        yield { topic: message.event, data: JSON.parse(message.data) as unknown, id: message.id };
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function toError(response: Response): Promise<ControlApiError> {
  const text = await response.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; message?: unknown; details?: unknown } };
    if (body.error && typeof body.error.code === "string" && typeof body.error.message === "string")
      return new ControlApiError(response.status, body.error.code, body.error.message, body.error.details);
  } catch {
    // Not JSON.
  }
  return new ControlApiError(response.status, `http-${response.status}`, text.trim().slice(0, 300) || `HTTP ${response.status}`);
}

// Keeps every event of an open stream and waits for ones that match. Used by tests and the
// qualification suites to follow plans and the network without polling.
export class EventLog {
  readonly events: ControlEvent[] = [];
  readonly #controller = new AbortController();
  readonly #waiters = new Set<{ check(event: ControlEvent): boolean }>();
  #failure: unknown = null;
  #ended: Promise<void> = Promise.resolve();

  // Opens the stream and returns once the server has answered.
  static async open(client: ControlClient): Promise<EventLog> {
    const log = new EventLog();
    const stream = await client.openEvents(log.#controller.signal);
    log.#ended = (async () => {
      try {
        for await (const event of stream) log.#add(event);
      } catch (error) {
        if (!log.#controller.signal.aborted) log.#failure = error;
      }
    })();
    return log;
  }

  // Data of every event on a topic so far.
  all<T>(topic: string): T[] {
    return this.events.filter((event) => event.topic === topic).map((event) => event.data as T);
  }

  latest<T>(topic: string): T | undefined {
    return this.all<T>(topic).at(-1);
  }

  // Resolves with the data of the first event on the topic, at or after index `from` of `events`,
  // that matches. Rejects after the timeout, or if the stream fails.
  waitFor<T>(topic: string, matches: (data: T) => boolean, options: { timeoutMs?: number; from?: number } = {}): Promise<T> {
    const found = this.events.slice(options.from ?? 0).find((event) => event.topic === topic && matches(event.data as T));
    if (found) return Promise.resolve(found.data as T);
    if (this.#failure !== null) return Promise.reject(this.#failure);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`no "${topic}" event matched within ${options.timeoutMs ?? 5000} ms`));
      }, options.timeoutMs ?? 5000);
      const waiter = {
        check: (event: ControlEvent): boolean => {
          if (event.topic !== topic || !matches(event.data as T)) return false;
          clearTimeout(timer);
          resolve(event.data as T);
          return true;
        },
      };
      this.#waiters.add(waiter);
    });
  }

  async close(): Promise<void> {
    this.#controller.abort();
    await this.#ended;
  }

  #add(event: ControlEvent): void {
    this.events.push(event);
    for (const waiter of [...this.#waiters]) if (waiter.check(event)) this.#waiters.delete(waiter);
  }
}
