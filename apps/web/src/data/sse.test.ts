import assert from "node:assert/strict";
import { test } from "node:test";
import type { StreamState } from "../provisional-contracts.ts";
import { connectEventStream, readEventStream, SseParser, type SseMessage } from "./sse.ts";

function parseAll(chunks: string[]): { messages: SseMessage[]; parser: SseParser } {
  const parser = new SseParser();
  const messages = chunks.flatMap((c) => parser.push(c));
  return { messages, parser };
}

test("fields, multi-line data, and the default event name", () => {
  const { messages } = parseAll(['event: network\ndata: {"a":1}\n\n', "data: line 1\ndata: line 2\n\n"]);
  assert.deepEqual(messages, [
    { event: "network", data: '{"a":1}', lastEventId: "" },
    { event: "message", data: "line 1\nline 2", lastEventId: "" },
  ]);
});

test("chunks split anywhere, including inside CRLF", () => {
  const stream = "id: 7\r\nevent: plan\r\ndata: x\r\n\r\ndata: y\r\r";
  for (let size = 1; size <= stream.length; size++) {
    const chunks: string[] = [];
    for (let i = 0; i < stream.length; i += size) chunks.push(stream.slice(i, i + size));
    const { messages } = parseAll(chunks);
    assert.deepEqual(
      messages,
      [
        { event: "plan", data: "x", lastEventId: "7" },
        { event: "message", data: "y", lastEventId: "7" },
      ],
      `chunk size ${size}`,
    );
  }
});

test("comments, unknown fields, a leading BOM, one stripped space, and colonless fields", () => {
  const { messages } = parseAll(["﻿: keep-alive\nfoo: bar\ndata:  two spaces\ndata\n\n"]);
  assert.deepEqual(messages, [{ event: "message", data: " two spaces\n", lastEventId: "" }]);
});

test("ids persist across messages, retry is read, and an event without data is not dispatched", () => {
  const { messages, parser } = parseAll(["id: 1\ndata: a\n\nretry: 2500\nevent: nothing\n\ndata: b\n\nretry: soon\n\n"]);
  assert.deepEqual(
    messages.map((m) => [m.event, m.data, m.lastEventId]),
    [
      ["message", "a", "1"],
      ["message", "b", "1"],
    ],
  );
  assert.equal(parser.retry, 2500);
  assert.equal(parser.lastEventId, "1");
});

test("an unfinished message at the end of the stream is dropped", () => {
  const { messages } = parseAll(["data: complete\n\ndata: cut off"]);
  assert.equal(messages.length, 1);
});

test("a byte stream is decoded across chunk boundaries", async () => {
  const bytes = new TextEncoder().encode("data: café ☕\n\n");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const seen: string[] = [];
  await readEventStream(body, new SseParser(), (m) => seen.push(m.data));
  assert.deepEqual(seen, ["café ☕"]);
});

function streamResponse(text: string, status = 200, type = "text/event-stream"): Response {
  return new Response(text, { status, headers: { "content-type": type } });
}

test("the stream sends the token header, resumes with Last-Event-ID, and stops when aborted", async () => {
  const controller = new AbortController();
  const requests: Array<Record<string, string>> = [];
  const states: StreamState[] = [];
  const messages: string[] = [];
  let attempt = 0;
  await connectEventStream({
    url: "/api/events",
    headers: () => ({ Authorization: "Bearer tok" }),
    fetch: async (url, init) => {
      assert.equal(url, "/api/events");
      requests.push(init?.headers as Record<string, string>);
      attempt += 1;
      if (attempt === 1) return streamResponse("retry: 5\nid: 41\nevent: network\ndata: {}\n\n");
      if (attempt === 2) throw new TypeError("connection reset");
      if (attempt === 3) return streamResponse("id: 42\nevent: plan\ndata: {}\n\n");
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    },
    onMessage: (m) => messages.push(`${m.event}#${m.lastEventId}`),
    onState: (s) => states.push(s),
    signal: controller.signal,
    sleep: async () => {},
  });
  assert.deepEqual(messages, ["network#41", "plan#42"]);
  assert.equal(requests[0]?.Authorization, "Bearer tok");
  assert.equal(requests[0]?.Accept, "text/event-stream");
  assert.equal(requests[0]?.["Last-Event-ID"], undefined);
  assert.equal(requests[1]?.["Last-Event-ID"], "41");
  assert.equal(requests[3]?.["Last-Event-ID"], "42");
  assert.deepEqual(states, ["connecting", "open", "reconnecting", "open", "reconnecting", "closed"]);
});

test("backoff doubles while the daemon is unreachable, and resets once it opens", async () => {
  const controller = new AbortController();
  const waits: number[] = [];
  let attempt = 0;
  await connectEventStream({
    url: "/api/events",
    headers: () => ({}),
    fetch: async () => {
      attempt += 1;
      if (attempt <= 3) return streamResponse("nope", 502, "text/plain");
      if (attempt === 4) return streamResponse("data: ok\n\n");
      if (attempt === 5) return streamResponse("nope", 502, "text/plain");
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    },
    onMessage: () => {},
    signal: controller.signal,
    initialDelayMs: 100,
    maxDelayMs: 250,
    sleep: async (ms) => void waits.push(ms),
  });
  assert.deepEqual(waits, [100, 200, 250, 100, 100]);
});

test("an unauthorized stream stops instead of retrying", async () => {
  const states: StreamState[] = [];
  let attempts = 0;
  await connectEventStream({
    url: "/api/events",
    headers: () => ({ Authorization: "Bearer wrong" }),
    fetch: async () => {
      attempts += 1;
      return new Response("unauthorized", { status: 401 });
    },
    onMessage: () => {},
    onState: (s) => states.push(s),
    signal: new AbortController().signal,
    sleep: async () => {},
  });
  assert.equal(attempts, 1);
  assert.deepEqual(states, ["connecting", "unauthorized"]);
});
