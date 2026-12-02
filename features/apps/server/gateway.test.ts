import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AppSpec } from "@sandtable/model";
import { gzipSync } from "node:zlib";
import { NOT_APPROVED_MESSAGE } from "../shared/gateway.ts";
import type { AppJson } from "../shared/types.ts";
import type { CallRecord } from "./calls.ts";
import { contentTypeOf, createGateway, crossSiteRefusal, type Gateway, type GatewaySource } from "./gateway.ts";

const app: AppSpec = { id: "hello", title: "Hello", ui: { dir: "ui" }, on: ["bank-a", "bank-b"], users: ["alice-app", "bob-app"] };

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let dir: string;
let upstream: Server;
let upstreamUrl: string;
const seen: Seen[] = [];
let release: (() => void) | null = null;
let gateway: Gateway;
let base: string;
let port: number;
const state = { approved: false, files: new Map<string, string>() };

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const recorded: CallRecord[] = [];

const source: GatewaySource = {
  app: () => app,
  uiRoot: () => join(dir, "ui"),
  approved: async () => state.approved,
  approvedFile: (path) => state.files.get(path),
  ledger: (unit) => (unit === "bank-b" ? { base: "http://127.0.0.1:9" } : { base: upstreamUrl }),
  token: async (unit, user) => `token-${user}@${unit}`,
  appJson: async (): Promise<AppJson> => ({ version: 1, app: { id: "hello", title: "Hello" }, network: "demo", units: [], users: [] }),
  recordCall: (call) => void recorded.push(call),
  log: () => undefined,
};

// What the stub node answers a submission: the transaction, or the node's own error, as the JSON
// Ledger API's fixtures in packages/canton-client hold them.
function fixtureBody(name: string): unknown {
  return (
    JSON.parse(readFileSync(new URL(`../../../packages/canton-client/src/testdata/ledger/${name}.json`, import.meta.url), "utf8")) as {
      response: { body: unknown };
    }
  ).response.body;
}

const FILES: Record<string, string> = {
  "index.html": "<!doctype html><title>Hello</title>",
  "app.js": "export const hello = 1;",
  "styles/site.css": "body { color: black }",
  "docs/index.html": "<p>docs</p>",
};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "st-gateway-"));
  for (const [path, text] of Object.entries(FILES)) {
    await mkdir(join(dir, "ui", path, ".."), { recursive: true });
    await writeFile(join(dir, "ui", path), text);
    state.files.set(path, sha(text));
  }
  await writeFile(join(dir, "secret.txt"), "outside");
  await symlink(join(dir, "secret.txt"), join(dir, "ui", "link.txt"));

  upstream = createServer((request, response) => {
    // Like the JSON Ledger API past its body size limit: it answers at once and resets the
    // connection while the body is still being sent.
    if (request.url === "/v2/too-large") {
      response.writeHead(413, { "Content-Type": "text/plain" });
      response.end("EntityStreamSizeException: incoming entity size exceeded size limit");
      response.on("finish", () => request.socket.destroy());
      return;
    }
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body });
      if (request.url === "/v2/commands/submit-and-wait-for-transaction") {
        const failing = body.includes('"choice":"Offer"');
        const answer = JSON.stringify(fixtureBody(failing ? "submit-contract-not-found" : "submit"));
        // The node may compress what it answers; the page gets it as it was sent.
        response.writeHead(failing ? 404 : 200, { "Content-Type": "application/json", ...(failing ? {} : { "Content-Encoding": "gzip" }) });
        response.end(failing ? answer : gzipSync(answer));
        return;
      }
      if (request.url === "/v2/commands/bad") {
        response.writeHead(400, { "Content-Type": "text/plain" });
        response.end("Invalid value for: body");
        return;
      }
      if (request.url?.startsWith("/v2/stream")) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.write('{"first":true}\n');
        release = () => response.end('{"last":true}\n');
        return;
      }
      response.writeHead(request.url?.startsWith("/v2/missing") ? 404 : 200, { "Content-Type": "application/json", "Set-Cookie": "a=b", "X-Upstream": "yes" });
      response.end(JSON.stringify({ path: request.url, method: request.method }));
    });
  });
  upstream.on("upgrade", (request: IncomingMessage, socket: Socket) => {
    seen.push({ method: "UPGRADE", url: request.url ?? "", headers: request.headers, body: "" });
    const accept = createHash("sha1")
      .update(`${String(request.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: daml.ws.auth\r\n\r\n`,
    );
    // Echoes what arrives, so the test sees bytes cross both ways.
    socket.on("data", (data: Buffer) => socket.write(Buffer.concat([Buffer.from("echo:"), data])));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  gateway = createGateway(0, source);
  await gateway.listen();
  port = gateway.port;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await gateway.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { Host: `127.0.0.1:${port}`, ...init.headers } },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

test("before approval, every path answers 403: a page for the UI, the JSON error under /sandtable/", async () => {
  state.approved = false;
  const page = await call("/");
  assert.equal(page.status, 403);
  assert.match(page.headers["content-type"] ?? "", /text\/html/);
  assert.match(page.body, /has not been approved yet/);
  const json = await call("/sandtable/app.json");
  assert.equal(json.status, 403);
  assert.deepEqual(JSON.parse(json.body), { error: { code: "forbidden", message: NOT_APPROVED_MESSAGE } });
  const ledger = await call("/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end");
  assert.equal(ledger.status, 403);
  assert.equal(seen.length, 0, "nothing reached the node");
});

test("static files: content types, a folder's index, the single-page fallback, and nothing outside the folder", async () => {
  state.approved = true;
  const index = await call("/");
  assert.equal(index.status, 200);
  assert.equal(index.body, FILES["index.html"]);
  assert.equal(index.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(index.headers["x-content-type-options"], "nosniff");
  assert.equal((await call("/app.js")).headers["content-type"], "text/javascript; charset=utf-8");
  assert.equal((await call("/styles/site.css")).body, FILES["styles/site.css"]);
  assert.equal((await call("/docs/")).body, FILES["docs/index.html"]);
  const route = await call("/vaults/42");
  assert.equal(route.status, 200, "a path without an extension is the app's own route");
  assert.equal(route.body, FILES["index.html"]);
  assert.equal((await call("/missing.png")).status, 404);
  for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/styles/..%2f..%2fsecret.txt", "/link.txt", "/%00"]) {
    const answer = await call(path);
    assert.notEqual(answer.status, 200, path);
    assert.ok(!answer.body.includes("outside"), path);
  }
  assert.equal((await call("/", { method: "POST" })).status, 405);
  assert.equal((await call("/", { headers: { Host: "evil.example" } })).status, 403, "another host name is refused");
  assert.equal(contentTypeOf("a.wasm"), "application/wasm");
  assert.equal(contentTypeOf("a.unknown"), "application/octet-stream");
});

test("a UI file that changed after the approval is not served", async () => {
  state.approved = true;
  await writeFile(join(dir, "ui", "app.js"), "export const hello = 2;");
  try {
    const answer = await call("/app.js");
    assert.equal(answer.status, 403);
    assert.match(answer.body, /not been approved/);
  } finally {
    await writeFile(join(dir, "ui", "app.js"), FILES["app.js"] ?? "");
  }
});

test("app.json is served from the source, with no token in it", async () => {
  state.approved = true;
  const answer = await call("/sandtable/app.json");
  assert.equal(answer.status, 200);
  assert.equal((JSON.parse(answer.body) as AppJson).network, "demo");
  assert.equal(answer.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal((await call("/sandtable/other")).status, 404);
});

test("ledger calls reach the unit with the user's token, the query kept, and the page's cookies and origin left behind", async () => {
  state.approved = true;
  seen.length = 0;
  const answer = await call("/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end?x=1&y=2", {
    headers: { Cookie: "session=secret", Authorization: "Bearer page-token", Origin: base, "Sec-Fetch-Site": "same-origin", Accept: "application/json" },
  });
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body), { path: "/v2/state/ledger-end?x=1&y=2", method: "GET" });
  assert.equal(answer.headers["x-upstream"], "yes");
  assert.equal(answer.headers["set-cookie"], undefined, "the node sets no cookie on the app's origin");
  const call0 = seen[0];
  assert.equal(call0?.headers.authorization, "Bearer token-alice-app@bank-a");
  assert.equal(call0?.headers.cookie, undefined);
  assert.equal(call0?.headers.origin, undefined);
  assert.equal(call0?.headers.accept, "application/json");
  assert.equal(call0?.headers.host, new URL(upstreamUrl).host);

  const posted = await call("/sandtable/ledger/bank-a/bob-app/v2/commands/submit-and-wait", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: [] }),
  });
  assert.equal(posted.status, 200);
  assert.equal(seen[1]?.body, '{"commands":[]}');
  assert.equal(seen[1]?.headers.authorization, "Bearer token-bob-app@bank-a");
  assert.equal((await call("/sandtable/ledger/bank-a/alice-app/v2/missing")).status, 404, "the node's own answer comes back as it is");
});

test("a streamed answer reaches the page as it comes, before the node ends it", async () => {
  state.approved = true;
  const first = await new Promise<string>((resolve, reject) => {
    const req = httpRequest(
      { hostname: "127.0.0.1", port, path: "/sandtable/ledger/bank-a/alice-app/v2/stream", headers: { Host: `127.0.0.1:${port}` } },
      (res) => {
        res.once("data", (chunk: Buffer) => {
          resolve(chunk.toString());
          release?.();
          res.resume();
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(first, '{"first":true}\n');
});

test("a unit the app does not reach, a user it does not declare, and a unit that is down are refused clearly", async () => {
  state.approved = true;
  const unit = await call("/sandtable/ledger/issuer/alice-app/v2/state/ledger-end");
  assert.equal(unit.status, 404);
  assert.match((JSON.parse(unit.body) as { error: { message: string } }).error.message, /does not reach unit issuer. Its units: bank-a, bank-b/);
  const user = await call("/sandtable/ledger/bank-a/ledger-api-user/v2/state/ledger-end");
  assert.equal(user.status, 403);
  assert.match((JSON.parse(user.body) as { error: { message: string } }).error.message, /may not act as user ledger-api-user/);
  const down = await call("/sandtable/ledger/bank-b/bob-app/v2/state/ledger-end");
  assert.equal(down.status, 502);
  const error = (JSON.parse(down.body) as { error: { code: string; message: string } }).error;
  assert.equal(error.code, "node-unreachable");
  assert.match(error.message, /bank-b's JSON Ledger API at http:\/\/127.0.0.1:9 does not answer/);
});

test("other sites, and other apps' pages, may not use the gateway; a dev server forwarding /sandtable may", async () => {
  state.approved = true;
  const path = "/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end";
  assert.equal((await call(path, { headers: { Origin: "http://evil.example" } })).status, 403);
  assert.equal((await call(path, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await call(path, { headers: { Origin: "http://127.0.0.1:20301", "Sec-Fetch-Site": "same-site" } })).status, 403, "another app's page");
  assert.equal((await call(path, { headers: { Origin: "http://localhost:5173", "Sec-Fetch-Site": "same-origin" } })).status, 200, "a dev server");
  assert.equal((await call(path, { headers: { Origin: `http://localhost:${port}` } })).status, 200);
  // A dev server's origin without Sec-Fetch-Site, as an older browser sends it.
  assert.equal((await call(path, { headers: { Origin: "http://127.0.0.1:5173" } })).status, 200, "a dev server, older browser");
  assert.equal((await call(path, { headers: { Origin: "null" } })).status, 403);
  assert.equal(
    crossSiteRefusal({ origin: "http://evil.example", "sec-fetch-site": "same-origin" }, new Set()),
    "origin http://evil.example may not use this app's gateway",
  );
  // Navigating to the app from anywhere is fine: only /sandtable/ is guarded.
  assert.equal((await call("/", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 200);
});

function upgradeThrough(
  path: string,
  protocols: string | null,
  origin = base,
): Promise<{ status: number; headers: IncomingHttpHeaders; socket: Socket | null; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      Host: `127.0.0.1:${port}`,
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      Origin: origin,
    };
    if (protocols !== null) headers["Sec-WebSocket-Protocol"] = protocols;
    const req = httpRequest({ hostname: "127.0.0.1", port, path, headers });
    req.on("upgrade", (res, socket) => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket, body: "" }));
    req.on("response", (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket: null, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("WebSockets: the token goes as the subprotocol the node asks for, and the page gets only what it offered", async () => {
  state.approved = true;
  seen.length = 0;
  const opened = await upgradeThrough("/sandtable/ledger/bank-a/alice-app/v2/updates?x=1", "daml.ws.auth, jwt.token.page-made-up");
  assert.equal(opened.status, 101);
  assert.equal(opened.headers["sec-websocket-protocol"], "daml.ws.auth");
  const upgrade = seen.find((item) => item.method === "UPGRADE");
  assert.equal(upgrade?.url, "/v2/updates?x=1");
  assert.equal(upgrade?.headers["sec-websocket-protocol"], "daml.ws.auth, jwt.token.token-alice-app@bank-a");
  assert.equal(upgrade?.headers.authorization, "Bearer token-alice-app@bank-a");
  const socket = opened.socket;
  assert.ok(socket !== null);
  const echoed = await new Promise<string>((resolve) => {
    socket.once("data", (data: Buffer) => resolve(data.toString()));
    socket.write("ping");
  });
  assert.equal(echoed, "echo:ping");
  socket.destroy();

  // A page that offers no subprotocol gets none back, so its browser accepts the handshake.
  const bare = await upgradeThrough("/sandtable/ledger/bank-a/alice-app/v2/updates", null);
  assert.equal(bare.status, 101);
  assert.equal(bare.headers["sec-websocket-protocol"], undefined);
  bare.socket?.destroy();

  const refused = await upgradeThrough("/sandtable/ledger/bank-a/alice-app/v2/updates", "daml.ws.auth", "http://evil.example");
  assert.equal(refused.status, 403);
  state.approved = false;
  const unapproved = await upgradeThrough("/sandtable/ledger/bank-a/alice-app/v2/updates", "daml.ws.auth");
  assert.equal(unapproved.status, 403);
  assert.match(unapproved.body, /not been approved/);
  state.approved = true;
  const down = await upgradeThrough("/sandtable/ledger/bank-b/bob-app/v2/updates", "daml.ws.auth");
  assert.equal(down.status, 502);
});

test("the call log: every ledger call once its answer ends, with the submission's commands, its update id, and the node's error", async () => {
  state.approved = true;
  recorded.length = 0;
  const create = { CreateCommand: { templateId: "#hello:Hello:Token", createArguments: { owner: "alice::1220", description: "private words" } } };
  const submitted = await call("/sandtable/ledger/bank-a/alice-app/v2/commands/submit-and-wait-for-transaction", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept-Encoding": "gzip" },
    body: JSON.stringify({ commands: { commands: [create], commandId: "c1", actAs: ["alice::1220"] } }),
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.headers["content-encoding"], "gzip", "the answer reaches the page as the node sent it");
  const offer = { ExerciseCommand: { templateId: "#hello:Hello:Token", contractId: "00ab", choice: "Offer", choiceArgument: { newOwner: "bob::1220" } } };
  const failed = await call("/sandtable/ledger/bank-a/alice-app/v2/commands/submit-and-wait-for-transaction", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: { commands: [offer] } }),
  });
  assert.equal(failed.status, 404);
  assert.equal((await call("/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end?x=1")).status, 200);
  assert.equal((await call("/sandtable/ledger/bank-a/alice-app/v2/commands/bad", { method: "POST", body: "{" })).status, 400);
  assert.equal((await call("/sandtable/ledger/bank-a/carol-app/v2/state/ledger-end")).status, 403);
  assert.equal((await call("/sandtable/ledger/bank-b/bob-app/v2/state/ledger-end")).status, 502);
  assert.equal((await call("/sandtable/app.json")).status, 200);
  assert.equal((await call("/index.html")).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(recorded.length, 6, "app.json and the UI's files are not ledger calls");
  const [ok, notFound, read, bad, refused, down] = recorded;
  assert.deepEqual(
    { ...ok, at: undefined, durationMs: undefined },
    {
      at: undefined,
      durationMs: undefined,
      user: "alice-app",
      unit: "bank-a",
      method: "POST",
      path: "/v2/commands/submit-and-wait-for-transaction",
      websocket: false,
      status: 200,
      commands: [
        { kind: "create", templateId: "#hello:Hello:Token", choice: null, argumentsBytes: JSON.stringify(create.CreateCommand.createArguments).length },
      ],
      updateId: "122060222cc32e6f305a9f37ebbc2b435962b325ed513a97fff4b65a184a15e202ff",
      offset: 345,
      error: null,
    },
  );
  assert.match(ok?.at ?? "", /^\d{4}-\d{2}-\d{2}T/);
  assert.ok((ok?.durationMs ?? -1) >= 0);
  assert.equal(notFound?.status, 404);
  assert.deepEqual(notFound?.commands, [
    { kind: "exercise", templateId: "#hello:Hello:Token", choice: "Offer", argumentsBytes: JSON.stringify(offer.ExerciseCommand.choiceArgument).length },
  ]);
  assert.equal(notFound?.error?.source, "node");
  assert.equal(notFound?.error?.code, "CONTRACT_NOT_FOUND");
  assert.match(notFound?.error?.message ?? "", /^Contract could not be found with id/);
  assert.deepEqual(
    { path: read?.path, status: read?.status, commands: read?.commands, error: read?.error },
    { path: "/v2/state/ledger-end", status: 200, commands: null, error: null },
  );
  assert.deepEqual(bad?.error, { source: "node", code: "HTTP 400", message: "Invalid value for: body" });
  assert.deepEqual(
    { user: refused?.user, status: refused?.status, source: refused?.error?.source, code: refused?.error?.code },
    { user: "carol-app", status: 403, source: "gateway", code: "forbidden" },
  );
  assert.deepEqual({ unit: down?.unit, status: down?.status, code: down?.error?.code }, { unit: "bank-b", status: 502, code: "node-unreachable" });
  const text = JSON.stringify(recorded);
  assert.ok(!text.includes("token-"), "no token is recorded");
  assert.ok(!text.includes("private words") && !text.includes("bob::1220"), "no argument is recorded");
});

test("the call log records WebSockets at their handshake, and refusals before approval", async () => {
  recorded.length = 0;
  state.approved = true;
  const opened = await upgradeThrough("/sandtable/ledger/bank-a/alice-app/v2/updates", "daml.ws.auth");
  assert.equal(opened.status, 101);
  opened.socket?.destroy();
  state.approved = false;
  assert.equal((await call("/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end")).status, 403);
  state.approved = true;
  assert.deepEqual(
    recorded.map((item) => [item.websocket, item.path, item.status, item.error?.code ?? null]),
    [
      [true, "/v2/updates", 101, null],
      [false, "/v2/state/ledger-end", 403, "forbidden"],
    ],
  );
});

test("a body the node refuses for its size is answered 413, not as an unreachable node", async () => {
  state.approved = true;
  const size = 16 * 1024 * 1024;
  // The page keeps sending after the answer, so its own socket may report the closed connection:
  // that is the page's, and expected.
  const answer = await new Promise<Answer>((resolve) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "/sandtable/ledger/bank-a/alice-app/v2/too-large",
        method: "POST",
        headers: { Host: `127.0.0.1:${port}`, "Content-Length": String(size) },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("socket", (socket) => socket.on("error", () => undefined));
    req.on("error", (error) => resolve({ status: -1, headers: {}, body: String(error) }));
    req.end(Buffer.alloc(size, 120));
  });
  assert.equal(answer.status, 413, answer.body);
  // Whichever came first, the node's answer or the reset: either the node's own text, or the
  // gateway's reason.
  assert.match(answer.body, /EntityStreamSizeException|closed the connection before it read the whole request body/);
  assert.doesNotMatch(answer.body, /node-unreachable/);
});
