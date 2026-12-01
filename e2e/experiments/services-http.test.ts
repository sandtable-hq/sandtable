import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createServer as createH2Server, type Http2Server } from "node:http2";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import {
  brief,
  couldNotAnswer,
  getWithHost,
  grpcEmptyCall,
  GRPC_STATUS,
  http,
  jwtShape,
  poll,
  routeFor,
  startProxy,
  underPrefix,
  type ProxyRoute,
} from "./services-http.ts";

const servers: (Server | Http2Server)[] = [];
after(async () => {
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function listen<T extends Server | Http2Server>(server: T): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// A server that answers with who it is, the path, and the Host header it got.
async function echo(name: string): Promise<string> {
  const address = await listen(
    createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ name, path: request.url, host: request.headers.host, authorization: request.headers.authorization ?? null }));
    }),
  );
  return `http://${address}`;
}

test("underPrefix and routeFor pick the longest prefix, on path boundaries", () => {
  assert.ok(underPrefix("/api/validator", "/api/validator"));
  assert.ok(underPrefix("/api/validator", "/api/validator/v0/wallet/user-status"));
  assert.ok(underPrefix("/api/validator", "/api/validator?x=1"));
  assert.ok(!underPrefix("/api/validator", "/api/validators"));
  const fallback: ProxyRoute = { prefix: "/", target: "http://ui" };
  const routes: ProxyRoute[] = [
    { prefix: "/api", target: "http://api" },
    { prefix: "/api/validator", target: "http://validator" },
  ];
  assert.equal(routeFor(routes, fallback, "/api/validator/v0/x").target, "http://validator");
  assert.equal(routeFor(routes, fallback, "/api/other").target, "http://api");
  assert.equal(routeFor(routes, fallback, "/index.html").target, "http://ui");
});

test("startProxy serves one origin over two targets, keeps paths and tokens, and sets Host", async () => {
  const ui = await echo("ui");
  const validator = await echo("validator");
  const proxy = await startProxy([{ prefix: "/api/validator", target: validator }], { prefix: "/", target: ui, host: "wallet.localhost" });
  try {
    const page = await http(`${proxy.origin}/config.js`);
    assert.deepEqual(page.json, { name: "ui", path: "/config.js", host: "wallet.localhost", authorization: null });
    const api = await http(`${proxy.origin}/api/validator/v0/wallet/user-status`, { token: "t0k3n" });
    assert.deepEqual(api.json, {
      name: "validator",
      path: "/api/validator/v0/wallet/user-status",
      host: new URL(validator).host,
      authorization: "Bearer t0k3n",
    });
    assert.deepEqual(
      proxy.seen.map((entry) => [entry.path, entry.target]),
      [
        ["/config.js", ui],
        ["/api/validator/v0/wallet/user-status", validator],
      ],
    );
  } finally {
    await proxy.close();
  }
});

test("http reports a refused connection as status 0 instead of throwing", async () => {
  const answer = await http("http://127.0.0.1:1/never", { timeoutMs: 2000 });
  assert.equal(answer.status, 0);
  assert.match(answer.text, /^no answer/);
});

test("getWithHost sends the Host header fetch cannot", async () => {
  const origin = await echo("nginx");
  const answer = await getWithHost(`${origin}/x?y=1`, "wallet.localhost");
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json, { name: "nginx", path: "/x?y=1", host: "wallet.localhost", authorization: null });
});

test("brief shortens and redacts", () => {
  const token = `eyJhbGciOiJIUzI1NiJ9.${"a".repeat(20)}.${"b".repeat(20)}`;
  assert.equal(brief({ status: 401, text: `bad token ${token}` }), "401 bad token <token>");
  assert.equal(brief({ status: 200, text: "x".repeat(10) }, 4), "200 xxxx...");
});

test("poll returns the value, or what it saw last when time runs out", async () => {
  let calls = 0;
  const found = await poll(async () => (++calls === 3 ? "ready" : undefined), { timeoutMs: 5000, intervalMs: 1 });
  assert.equal(found.value, "ready");
  const missed = await poll<string>(
    async () => {
      throw new Error("refused");
    },
    { timeoutMs: 20, intervalMs: 5 },
  );
  assert.equal(missed.value, undefined);
  assert.equal(missed.lastError, "refused");
});

test("grpcEmptyCall reads grpc-status from trailers and sends the token as a header", async () => {
  const seen: { path: string; auth: string | null; bytes: number }[] = [];
  const server = createH2Server();
  server.on("stream", (stream, headers) => {
    let bytes = 0;
    stream.on("data", (chunk: Buffer) => (bytes += chunk.length));
    stream.on("end", () => {
      const auth = typeof headers.authorization === "string" ? headers.authorization : null;
      seen.push({ path: String(headers[":path"]), auth, bytes });
      stream.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
      stream.on("wantTrailers", () => stream.sendTrailers(auth === null ? { "grpc-status": "16", "grpc-message": "missing%20token" } : { "grpc-status": "0" }));
      stream.end(auth === null ? undefined : Buffer.from([0, 0, 0, 0, 2, 8, 1]));
    });
  });
  const address = await listen(server);
  const denied = await grpcEmptyCall(address, "/com.daml.ledger.api.v2.StateService/GetLedgerEnd", null);
  assert.equal(denied.grpcStatus, GRPC_STATUS.unauthenticated);
  assert.equal(denied.grpcMessage, "missing token");
  const ok = await grpcEmptyCall(address, "/com.daml.ledger.api.v2.StateService/GetLedgerEnd", "t0k3n");
  assert.equal(ok.grpcStatus, GRPC_STATUS.ok);
  assert.equal(ok.messageBytes, 2);
  assert.deepEqual(seen, [
    { path: "/com.daml.ledger.api.v2.StateService/GetLedgerEnd", auth: null, bytes: 5 },
    { path: "/com.daml.ledger.api.v2.StateService/GetLedgerEnd", auth: "Bearer t0k3n", bytes: 5 },
  ]);
});

test("grpcEmptyCall reports a port where nothing listens", async () => {
  const answer = await grpcEmptyCall("127.0.0.1:1", "/x.Y/Z", null, 2000);
  assert.equal(answer.grpcStatus, null);
  assert.ok(answer.error);
});

test("jwtShape shows the algorithm, claim names, and audience, not the subject", () => {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "alice-app", aud: "https://canton.network.global" })}.sig`;
  assert.deepEqual(jwtShape(token), { alg: "HS256", claims: ["aud", "sub"], aud: "https://canton.network.global" });
  assert.equal(jwtShape("not a token"), null);
});

test("couldNotAnswer records an unresolved answer without secrets", () => {
  const result = couldNotAnswer(new Error("refused with Bearer abc.def.ghi"));
  assert.equal(result.resolved, false);
  assert.equal(result.answer, "The run could not answer this: refused with Bearer <token>");
});
