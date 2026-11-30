// Server-Sent Events read with streaming fetch, so the session token travels in
// a header (PLAN.md section 10.6). EventSource cannot set headers, and the
// token must never go in a query string.
//
// The parser follows the WHATWG HTML "event stream interpretation" rules.

import type { StreamState } from "../provisional-contracts.ts";

export interface SseMessage {
  /** The `event` field, "message" when absent. */
  event: string;
  data: string;
  /** The last event id seen on the stream so far, "" if none. */
  lastEventId: string;
}

/** Incremental parser. Feed it decoded text in chunks of any size. */
export class SseParser {
  #buffer = "";
  #data: string[] = [];
  #event = "";
  #idBuffer = "";
  #lastEventId = "";
  #retry: number | null = null;
  #sawFirstChunk = false;
  #skipLeadingLf = false;

  /** The last `retry` value the server sent, in milliseconds. */
  get retry(): number | null {
    return this.#retry;
  }

  get lastEventId(): string {
    return this.#lastEventId;
  }

  /** Parses a chunk and returns the messages it completed. */
  push(chunk: string): SseMessage[] {
    let text = chunk;
    if (!this.#sawFirstChunk && text.length > 0) {
      this.#sawFirstChunk = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    // A CR at the end of the previous chunk may be the first half of CRLF.
    if (this.#skipLeadingLf && text.startsWith("\n")) text = text.slice(1);
    this.#skipLeadingLf = false;

    this.#buffer += text;
    const messages: SseMessage[] = [];
    let start = 0;
    for (let i = 0; i < this.#buffer.length; i++) {
      const ch = this.#buffer[i];
      if (ch !== "\n" && ch !== "\r") continue;
      const line = this.#buffer.slice(start, i);
      if (ch === "\r") {
        if (i + 1 < this.#buffer.length) {
          if (this.#buffer[i + 1] === "\n") i += 1;
        } else {
          this.#skipLeadingLf = true;
        }
      }
      start = i + 1;
      const message = this.#line(line);
      if (message) messages.push(message);
    }
    this.#buffer = this.#buffer.slice(start);
    return messages;
  }

  #line(line: string): SseMessage | null {
    if (line === "") return this.#dispatch();
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        this.#data.push(value);
        break;
      case "event":
        this.#event = value;
        break;
      case "id":
        if (!value.includes("\u0000")) this.#idBuffer = value;
        break;
      case "retry":
        if (/^[0-9]+$/.test(value)) this.#retry = Number(value);
        break;
      default:
        break;
    }
    return null;
  }

  #dispatch(): SseMessage | null {
    this.#lastEventId = this.#idBuffer;
    if (this.#data.length === 0) {
      this.#event = "";
      return null;
    }
    const message: SseMessage = {
      event: this.#event === "" ? "message" : this.#event,
      data: this.#data.join("\n"),
      lastEventId: this.#lastEventId,
    };
    this.#data = [];
    this.#event = "";
    return message;
  }
}

/** Reads a response body to the end, calling `onMessage` for every message. */
export async function readEventStream(body: ReadableStream<Uint8Array>, parser: SseParser, onMessage: (message: SseMessage) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const message of parser.push(decoder.decode(value, { stream: true }))) onMessage(message);
    }
    for (const message of parser.push(decoder.decode())) onMessage(message);
  } finally {
    reader.releaseLock();
  }
}

export interface EventStreamOptions {
  url: string;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Headers for every attempt, including the token. Read again before each attempt. */
  headers: () => Record<string, string>;
  onMessage: (message: SseMessage) => void;
  onState?: ((state: StreamState) => void) | undefined;
  /** Called with each failed attempt, for diagnostics. */
  onError?: ((error: unknown) => void) | undefined;
  signal: AbortSignal;
  /** First delay before reconnecting, doubled after each failed attempt. */
  initialDelayMs?: number | undefined;
  maxDelayMs?: number | undefined;
  /** Waits; injectable so tests do not sleep. Resolves early when aborted. */
  sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
}

/**
 * Keeps an event stream open until `signal` aborts. Reconnects with backoff
 * after an error or the end of the stream, and sends Last-Event-ID so the
 * daemon can resume. Stops for good on 401 or 403: a token that is not
 * accepted will not become accepted by retrying.
 */
export async function connectEventStream(options: EventStreamOptions): Promise<void> {
  const initialDelay = options.initialDelayMs ?? 1000;
  const maxDelay = options.maxDelayMs ?? 30_000;
  const sleep = options.sleep ?? abortableSleep;
  const parser = new SseParser();
  let delay = initialDelay;
  let state: StreamState | null = null;
  const setState = (next: StreamState) => {
    if (next === state) return;
    state = next;
    options.onState?.(next);
  };

  setState("connecting");
  while (!options.signal.aborted) {
    let opened = false;
    try {
      const headers: Record<string, string> = { Accept: "text/event-stream", ...options.headers() };
      if (parser.lastEventId !== "") headers["Last-Event-ID"] = parser.lastEventId;
      const response = await options.fetch(options.url, {
        method: "GET",
        headers,
        cache: "no-store",
        credentials: "same-origin",
        signal: options.signal,
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        setState("unauthorized");
        return;
      }
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !response.body || !type.startsWith("text/event-stream")) {
        await response.body?.cancel();
        throw new Error(`Event stream refused: HTTP ${response.status} ${type}`);
      }
      opened = true;
      delay = initialDelay;
      setState("open");
      await readEventStream(response.body, parser, options.onMessage);
    } catch (error) {
      if (options.signal.aborted) break;
      options.onError?.(error);
    }
    if (options.signal.aborted) break;
    setState("reconnecting");
    const wait = opened && parser.retry !== null ? parser.retry : delay;
    if (!opened) delay = Math.min(maxDelay, delay * 2);
    await sleep(wait, options.signal);
  }
  setState("closed");
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}
