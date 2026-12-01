// A minimal WebSocket client (RFC 6455) over node:http, for the phase A0 experiments that look at what
// a page's WebSocket goes through: E15 (the JSON Ledger API's streams through the app gateway) and E20
// (completions). A browser's WebSocket hides the handshake answer, ping frames, and which side began
// closing; this client keeps all three, so a finding can say what the node and the gateway did.
//
// It speaks the base protocol only: no extensions are offered, text and binary messages are read,
// fragmented messages are joined, pings are answered, and every client frame is masked. The
// handshake checks Sec-WebSocket-Accept. A refused handshake rejects with WsRefused, carrying the
// HTTP status, headers, and body the server answered.

import { createHash, randomBytes } from "node:crypto";
import { request, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

// The Sec-WebSocket-Accept value for a Sec-WebSocket-Key.
export function acceptKey(key: string): string {
  return createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
}

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

// One frame on the wire. A client masks every frame it sends; a server never does.
export function encodeFrame(opcode: number, payload: Buffer, options: { mask?: boolean; fin?: boolean } = {}): Buffer {
  const fin = options.fin ?? true;
  const mask = options.mask ?? false;
  const length = payload.length;
  const maskBit = mask ? 0x80 : 0;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([(fin ? 0x80 : 0) | (opcode & 0x0f), maskBit | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
    header[1] = maskBit | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  if (!mask) return Buffer.concat([header, payload]);
  const key = randomBytes(4);
  const masked = Buffer.alloc(length);
  for (let index = 0; index < length; index++) masked[index] = (payload[index] ?? 0) ^ (key[index % 4] ?? 0);
  return Buffer.concat([header, key, masked]);
}

// Reads frames from a byte stream that arrives in pieces of any size.
export class FrameReader {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    const frames: Frame[] = [];
    for (;;) {
      const frame = this.#next();
      if (frame === null) return frames;
      frames.push(frame);
    }
  }

  #next(): Frame | null {
    const buffer = this.#buffer;
    if (buffer.length < 2) return null;
    const first = buffer[0] ?? 0;
    const second = buffer[1] ?? 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return null;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return null;
      const big = buffer.readBigUInt64BE(2);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`a frame of ${big} bytes is longer than this client reads`);
      length = Number(big);
      offset = 10;
    }
    const masked = (second & 0x80) !== 0;
    const keyAt = offset;
    if (masked) offset += 4;
    if (buffer.length < offset + length) return null;
    const raw = buffer.subarray(offset, offset + length);
    const payload = Buffer.alloc(length);
    if (masked) {
      for (let index = 0; index < length; index++) payload[index] = (raw[index] ?? 0) ^ (buffer[keyAt + (index % 4)] ?? 0);
    } else {
      raw.copy(payload);
    }
    this.#buffer = buffer.subarray(offset + length);
    return { fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload };
  }
}

export function closePayload(code: number, reason = ""): Buffer {
  const text = Buffer.from(reason, "utf8");
  const payload = Buffer.alloc(2 + text.length);
  payload.writeUInt16BE(code, 0);
  text.copy(payload, 2);
  return payload;
}

// A close frame's code and reason. An empty close frame has no code.
export function readClosePayload(payload: Buffer): { code: number | null; reason: string } {
  if (payload.length < 2) return { code: null, reason: "" };
  return { code: payload.readUInt16BE(0), reason: payload.subarray(2).toString("utf8") };
}

export interface WsMessage {
  // Date.now() when the message was complete.
  at: number;
  text: string;
  bytes: number;
  binary: boolean;
}

export interface WsClosed {
  // Who sent the first close frame. "network" when the connection ended without one.
  by: "server" | "client" | "network";
  // The code of the server's close frame, when one arrived.
  code: number | null;
  reason: string;
  // Both close frames were exchanged before the connection ended.
  clean: boolean;
  at: number;
}

export class WsRefused extends Error {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;

  constructor(status: number, headers: IncomingHttpHeaders, body: string) {
    super(`the WebSocket handshake was answered ${status}${body.trim() === "" ? "" : `: ${body.trim().slice(0, 300)}`}`);
    this.name = "WsRefused";
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

export interface WsOptions {
  // An http:, https:, ws:, or wss: URL. Only plain HTTP is spoken.
  url: string;
  protocols?: readonly string[];
  // Extra handshake headers, such as Authorization for a direct call.
  headers?: Readonly<Record<string, string>>;
  // How long the handshake may take. Defaults to 15 seconds.
  timeoutMs?: number;
}

export interface WsConnection {
  // The handshake's answer.
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  // The subprotocol the server chose, or null.
  readonly protocol: string | null;
  readonly openedAt: number;
  // Every message received, in order.
  readonly messages: readonly WsMessage[];
  // When each ping arrived. Each was answered with a pong.
  readonly pings: readonly number[];
  readonly isOpen: boolean;
  // Resolves once the connection has ended, however it ended.
  readonly closed: Promise<WsClosed>;
  send(text: string): void;
  // The first message from index `from` on that matches, waiting up to `timeoutMs` for one to arrive.
  // Null when none did, or when the connection ended first.
  next(match: (message: WsMessage) => boolean, timeoutMs: number, from?: number): Promise<WsMessage | null>;
  // Sends a close frame and waits for the server's, then for the connection to end. After
  // `timeoutMs` the connection is cut and the result says it was not clean.
  close(code?: number, reason?: string, timeoutMs?: number): Promise<WsClosed>;
  destroy(): void;
}

// What a page sees: Node's global WebSocket, the same WHATWG API browsers have. It fails a handshake
// whose answer names a subprotocol the page did not offer, as browsers do.
export interface BrowserSocket {
  opened: boolean;
  // The subprotocol and extensions the server chose, as the API reports them.
  protocol: string;
  extensions: string;
  // Why it did not open, when it did not.
  error: string | null;
  messages: WsMessage[];
  // The close event: its code, reason, and wasClean.
  closed: Promise<{ code: number; reason: string; wasClean: boolean; at: number }>;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export function openBrowserWebSocket(url: string, protocols: readonly string[], timeoutMs = 15_000): Promise<BrowserSocket> {
  return new Promise<BrowserSocket>((resolve) => {
    const socket = new WebSocket(url.replace(/^http/, "ws"), [...protocols]);
    const messages: WsMessage[] = [];
    let error: string | null = null;
    let resolveClosed: (event: { code: number; reason: string; wasClean: boolean; at: number }) => void = () => undefined;
    const closed = new Promise<{ code: number; reason: string; wasClean: boolean; at: number }>((done) => (resolveClosed = done));
    const result = (opened: boolean): BrowserSocket => ({
      opened,
      protocol: socket.protocol,
      extensions: socket.extensions,
      error,
      messages,
      closed,
      send: (text) => socket.send(text),
      close: (code = 1000, reason = "") => socket.close(code, reason),
    });
    let settled = false;
    const settle = (opened: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result(opened));
    };
    const timer = setTimeout(() => {
      error = `did not open within ${timeoutMs} ms`;
      socket.close();
      settle(false);
    }, timeoutMs);
    socket.addEventListener("open", () => settle(true));
    socket.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : "";
      messages.push({ at: Date.now(), text, bytes: Buffer.byteLength(text), binary: typeof event.data !== "string" });
    });
    // A failed handshake fires "error" and, in Node's WebSocket, may never fire "close" nor let go of
    // its connection: it settles here, and the socket is closed once, outside the event (closing it
    // from inside fires "error" again, without end).
    let released = false;
    socket.addEventListener("error", (event) => {
      if (error === null) {
        const message = (event as { message?: unknown }).message;
        error = typeof message === "string" && message !== "" ? message : "the WebSocket failed";
      }
      settle(socket.readyState === WebSocket.OPEN);
      if (!released && socket.readyState === WebSocket.CONNECTING) {
        released = true;
        setImmediate(() => {
          if (socket.readyState === WebSocket.CONNECTING) socket.close();
        });
      }
    });
    socket.addEventListener("close", (event) => {
      resolveClosed({ code: event.code, reason: event.reason, wasClean: event.wasClean, at: Date.now() });
      settle(false);
    });
  });
}

export function openWebSocket(options: WsOptions): Promise<WsConnection> {
  const url = new URL(options.url.replace(/^ws(s?):/, "http$1:"));
  if (url.protocol !== "http:") throw new TypeError(`${url.protocol} is not spoken by this client: use http: or ws:`);
  const key = randomBytes(16).toString("base64");
  const headers: Record<string, string> = {
    ...options.headers,
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": key,
  };
  if (options.protocols !== undefined && options.protocols.length > 0) headers["Sec-WebSocket-Protocol"] = options.protocols.join(", ");
  const timeoutMs = options.timeoutMs ?? 15_000;
  return new Promise<WsConnection>((resolve, reject) => {
    const outgoing = request({ hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: "GET", headers, agent: false });
    const timer = setTimeout(() => outgoing.destroy(new Error(`no handshake answer within ${timeoutMs} ms`)), timeoutMs);
    outgoing.on("upgrade", (answer: IncomingMessage, socket: Socket, head: Buffer) => {
      clearTimeout(timer);
      if (answer.headers["sec-websocket-accept"] !== acceptKey(key)) {
        socket.destroy();
        reject(new Error("the server's Sec-WebSocket-Accept does not match the key sent"));
        return;
      }
      resolve(connection(answer, socket, head));
    });
    outgoing.on("response", (answer: IncomingMessage) => {
      clearTimeout(timer);
      const chunks: Buffer[] = [];
      answer.on("data", (chunk: Buffer) => chunks.push(chunk));
      answer.on("end", () => reject(new WsRefused(answer.statusCode ?? 0, answer.headers, Buffer.concat(chunks).toString("utf8"))));
      answer.on("error", (error) => reject(error));
    });
    outgoing.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    outgoing.end();
  });
}

function connection(answer: IncomingMessage, socket: Socket, head: Buffer): WsConnection {
  const reader = new FrameReader();
  const messages: WsMessage[] = [];
  const pings: number[] = [];
  const waiters = new Set<() => void>();
  let fragments: Buffer[] = [];
  let fragmentOpcode: number = OPCODE.text;
  let closeSent = false;
  let closeReceived: { code: number | null; reason: string } | null = null;
  let closeBy: "server" | "client" | null = null;
  let ended = false;
  let resolveClosed: (closed: WsClosed) => void = () => undefined;
  const closed = new Promise<WsClosed>((resolve) => (resolveClosed = resolve));
  const notify = (): void => {
    for (const waiter of [...waiters]) waiter();
  };

  const write = (opcode: number, payload: Buffer): void => {
    if (!socket.destroyed && socket.writable) socket.write(encodeFrame(opcode, payload, { mask: true }));
  };

  const deliver = (opcode: number, payload: Buffer): void => {
    messages.push({ at: Date.now(), text: opcode === OPCODE.text ? payload.toString("utf8") : "", bytes: payload.length, binary: opcode !== OPCODE.text });
    notify();
  };

  const handle = (frame: Frame): void => {
    switch (frame.opcode) {
      case OPCODE.text:
      case OPCODE.binary:
        if (frame.fin) deliver(frame.opcode, frame.payload);
        else {
          fragmentOpcode = frame.opcode;
          fragments = [frame.payload];
        }
        return;
      case OPCODE.continuation:
        fragments.push(frame.payload);
        if (frame.fin) {
          deliver(fragmentOpcode, Buffer.concat(fragments));
          fragments = [];
        }
        return;
      case OPCODE.ping:
        pings.push(Date.now());
        write(OPCODE.pong, frame.payload);
        return;
      case OPCODE.pong:
        return;
      case OPCODE.close:
        closeReceived = readClosePayload(frame.payload);
        if (!closeSent) {
          closeBy = "server";
          closeSent = true;
          write(OPCODE.close, closeReceived.code === null ? Buffer.alloc(0) : closePayload(closeReceived.code));
        }
        socket.end();
        return;
      default:
        // An opcode the protocol does not define: the connection is failed.
        socket.destroy();
    }
  };

  const onData = (chunk: Buffer): void => {
    try {
      for (const frame of reader.push(chunk)) handle(frame);
    } catch {
      socket.destroy();
    }
  };

  socket.setNoDelay(true);
  socket.on("data", onData);
  socket.on("error", () => undefined);
  socket.on("close", () => {
    ended = true;
    resolveClosed({
      by: closeBy ?? "network",
      code: closeReceived?.code ?? null,
      reason: closeReceived?.reason ?? "",
      clean: closeSent && closeReceived !== null,
      at: Date.now(),
    });
    notify();
  });
  if (head.length > 0) onData(head);

  const protocolHeader = answer.headers["sec-websocket-protocol"];
  return {
    status: answer.statusCode ?? 101,
    headers: answer.headers,
    protocol: typeof protocolHeader === "string" && protocolHeader !== "" ? protocolHeader : null,
    openedAt: Date.now(),
    messages,
    pings,
    get isOpen() {
      return !ended && !closeSent;
    },
    closed,
    send(text) {
      if (closeSent || ended) throw new Error("the WebSocket is closing or closed");
      write(OPCODE.text, Buffer.from(text, "utf8"));
    },
    next(match, timeoutMs, from = 0) {
      return new Promise<WsMessage | null>((resolve) => {
        let index = from;
        const check = (): boolean => {
          for (; index < messages.length; index++) {
            const message = messages[index];
            if (message !== undefined && match(message)) {
              done(message);
              return true;
            }
          }
          if (ended) {
            done(null);
            return true;
          }
          return false;
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        const done = (value: WsMessage | null): void => {
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve(value);
        };
        const waiter = (): void => {
          check();
        };
        if (!check()) waiters.add(waiter);
      });
    },
    close(code = 1000, reason = "", timeoutMs = 10_000) {
      if (!ended && !closeSent) {
        closeBy = "client";
        closeSent = true;
        write(OPCODE.close, closePayload(code, reason));
        const timer = setTimeout(() => socket.destroy(), timeoutMs);
        void closed.then(() => clearTimeout(timer));
      }
      return closed;
    },
    destroy() {
      socket.destroy();
    },
  };
}
