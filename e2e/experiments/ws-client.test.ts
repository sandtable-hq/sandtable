import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { after, before, test } from "node:test";
import {
  FrameReader,
  OPCODE,
  WsRefused,
  acceptKey,
  closePayload,
  encodeFrame,
  openBrowserWebSocket,
  openWebSocket,
  readClosePayload,
  type Frame,
} from "./ws-client.ts";

// A WebSocket server in the test, speaking the frames through the same encoder and reader. What each
// test makes it do is chosen by the path.
let server: Server;
let base = "";
const received: { path: string; frames: Frame[]; protocols: string; authorization: string | undefined }[] = [];

function serve(request: IncomingMessage, socket: Socket): void {
  const path = request.url ?? "/";
  if (path === "/refuse") {
    const body = JSON.stringify({ code: "PERMISSION_DENIED", cause: "no" });
    socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    return;
  }
  const record = {
    path,
    frames: [] as Frame[],
    protocols: String(request.headers["sec-websocket-protocol"] ?? ""),
    authorization: request.headers.authorization,
  };
  received.push(record);
  const accept = acceptKey(String(request.headers["sec-websocket-key"]));
  const protocol = path === "/bad-accept" ? "" : "Sec-WebSocket-Protocol: daml.ws.auth\r\n";
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${path === "/bad-accept" ? "nope" : accept}\r\n${protocol}\r\n`,
  );
  const send = (opcode: number, payload: Buffer, fin = true): void => {
    socket.write(encodeFrame(opcode, payload, { fin }));
  };
  if (path === "/fragments") {
    send(OPCODE.text, Buffer.from("hel"), false);
    send(OPCODE.continuation, Buffer.from("lo"), true);
  }
  if (path === "/ping") send(OPCODE.ping, Buffer.from("are you there"));
  if (path === "/server-closes") setTimeout(() => send(OPCODE.close, closePayload(1011, "bye")), 20);
  if (path === "/drop") setTimeout(() => socket.destroy(), 20);
  const reader = new FrameReader();
  socket.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      record.frames.push(frame);
      if (frame.opcode === OPCODE.text) send(OPCODE.text, frame.payload);
      if (frame.opcode === OPCODE.close) {
        if (path !== "/server-closes") send(OPCODE.close, frame.payload);
        socket.end();
      }
    }
  });
  socket.on("error", () => undefined);
}

before(async () => {
  server = createServer((_request, response) => response.writeHead(426).end());
  server.on("upgrade", serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("frames: lengths of every size round-trip, masked and not, read in pieces of one byte", () => {
  for (const size of [0, 125, 126, 65535, 65536, 70_000]) {
    for (const mask of [false, true]) {
      const payload = Buffer.alloc(size, size % 251);
      const encoded = encodeFrame(OPCODE.binary, payload, { mask });
      const reader = new FrameReader();
      const frames: Frame[] = [];
      // One byte at a time for the header, then the rest at once.
      for (let index = 0; index < Math.min(encoded.length, 14); index++) frames.push(...reader.push(encoded.subarray(index, index + 1)));
      if (encoded.length > 14) frames.push(...reader.push(encoded.subarray(14)));
      assert.equal(frames.length, 1, `size ${size}, mask ${mask}`);
      assert.equal(frames[0]?.opcode, OPCODE.binary);
      assert.equal(frames[0]?.fin, true);
      assert.ok(frames[0]?.payload.equals(payload), `size ${size}, mask ${mask}`);
    }
  }
});

test("frames: two frames in one chunk are both read, and a close frame's code and reason too", () => {
  const reader = new FrameReader();
  const frames = reader.push(Buffer.concat([encodeFrame(OPCODE.text, Buffer.from("a")), encodeFrame(OPCODE.close, closePayload(1000, "done"))]));
  assert.deepEqual(
    frames.map((frame) => frame.opcode),
    [OPCODE.text, OPCODE.close],
  );
  assert.deepEqual(readClosePayload(frames[1]?.payload ?? Buffer.alloc(0)), { code: 1000, reason: "done" });
  assert.deepEqual(readClosePayload(Buffer.alloc(0)), { code: null, reason: "" });
});

test("the handshake sends the subprotocols and headers, and a message round-trips masked", async () => {
  const ws = await openWebSocket({ url: `${base}/echo`, protocols: ["daml.ws.auth", "jwt.token.x"], headers: { Authorization: "Bearer y" } });
  assert.equal(ws.status, 101);
  assert.equal(ws.protocol, "daml.ws.auth");
  const big = "x".repeat(70_000);
  ws.send("hello");
  ws.send(big);
  assert.equal((await ws.next((message) => message.text === "hello", 2000))?.bytes, 5);
  assert.equal((await ws.next((message) => message.bytes === 70_000, 2000))?.text, big);
  const record = received.find((item) => item.path === "/echo");
  assert.equal(record?.protocols, "daml.ws.auth, jwt.token.x");
  assert.equal(record?.authorization, "Bearer y");
  const closed = await ws.close(1000, "done");
  assert.equal(closed.by, "client");
  assert.equal(closed.code, 1000);
  assert.equal(closed.clean, true);
  assert.equal(ws.isOpen, false);
});

test("fragmented messages are joined", async () => {
  const ws = await openWebSocket({ url: `${base.replace("http", "ws")}/fragments` });
  assert.equal((await ws.next(() => true, 2000))?.text, "hello");
  await ws.close();
});

test("a ping is counted and answered with a pong carrying its payload", async () => {
  const ws = await openWebSocket({ url: `${base}/ping` });
  const deadline = Date.now() + 2000;
  while (ws.pings.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(ws.pings.length, 1);
  const record = received.find((item) => item.path === "/ping");
  while (!record?.frames.some((frame) => frame.opcode === OPCODE.pong) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(record?.frames.find((frame) => frame.opcode === OPCODE.pong)?.payload.toString(), "are you there");
  await ws.close();
});

test("a close begun by the server is answered, and says who began it and with which code", async () => {
  const ws = await openWebSocket({ url: `${base}/server-closes` });
  const closed = await ws.closed;
  assert.deepEqual({ by: closed.by, code: closed.code, reason: closed.reason, clean: closed.clean }, { by: "server", code: 1011, reason: "bye", clean: true });
  const record = received.find((item) => item.path === "/server-closes");
  const deadline = Date.now() + 2000;
  while (!record?.frames.some((frame) => frame.opcode === OPCODE.close) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(readClosePayload(record?.frames.find((frame) => frame.opcode === OPCODE.close)?.payload ?? Buffer.alloc(0)).code, 1011);
  assert.equal(await ws.next(() => true, 100), null, "next answers null once the connection has ended");
});

test("a connection cut without a close frame is reported as not clean, by the network", async () => {
  const ws = await openWebSocket({ url: `${base}/drop` });
  const closed = await ws.closed;
  assert.equal(closed.by, "network");
  assert.equal(closed.code, null);
  assert.equal(closed.clean, false);
  assert.throws(() => ws.send("late"));
});

test("the global WebSocket opens when it offered the subprotocol the server names, and fails when it did not", async () => {
  const offered = await openBrowserWebSocket(`${base}/echo-browser`, ["daml.ws.auth"]);
  assert.equal(offered.opened, true);
  assert.equal(offered.protocol, "daml.ws.auth");
  offered.send("hi");
  const deadline = Date.now() + 2000;
  while (offered.messages.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(offered.messages[0]?.text, "hi");
  offered.close(1000, "done");
  const closed = await offered.closed;
  assert.equal(closed.code, 1000);
  assert.equal(closed.wasClean, true);

  // The test server always answers daml.ws.auth, as the JSON Ledger API does. (Offering nothing at all
  // makes Node's own WebSocket throw an uncaught TypeError instead of failing the handshake, so the
  // experiments never do that against a server that names a subprotocol.)
  const other = await openBrowserWebSocket(`${base}/echo-browser`, ["jwt.token.x"], 3000);
  assert.equal(other.opened, false);
  assert.notEqual(other.error, null);
});

test("a refused handshake rejects with the status and body the server answered", async () => {
  await assert.rejects(openWebSocket({ url: `${base}/refuse` }), (error: unknown) => {
    assert.ok(error instanceof WsRefused);
    assert.equal(error.status, 403);
    assert.match(error.body, /PERMISSION_DENIED/);
    return true;
  });
  await assert.rejects(openWebSocket({ url: `${base}/bad-accept` }), /Sec-WebSocket-Accept/);
  assert.throws(() => openWebSocket({ url: "https://127.0.0.1:1/" }), /https:/);
});
