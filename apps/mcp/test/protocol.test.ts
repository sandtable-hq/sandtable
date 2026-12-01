import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { ERROR, LEGACY_VERSIONS, ProtocolError, VERSION_META, handleMessage, serveStdio, type ToolServer } from "../src/index.ts";

const server: ToolServer = {
  info: { name: "sandtable", title: "Sandtable", version: "0.0.0" },
  instructions: async () => "how to use it",
  list: async () => [{ name: "echo", description: "Echoes", inputSchema: { type: "object" } }],
  call: async (name, args) => {
    if (name !== "echo") throw new ProtocolError(ERROR.invalidParams, `Unknown tool: ${name}`);
    return { content: [{ type: "text", text: JSON.stringify(args) }] };
  },
};

const request = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const modern = (extra: Record<string, unknown> = {}) => ({ _meta: { [VERSION_META]: "2026-07-28" }, ...extra });

test("a legacy client opens with initialize and gets the version it asked for, or the newest legacy one", async () => {
  const answer = (await handleMessage(
    server,
    request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } }),
  )) as {
    result: Record<string, unknown>;
  };
  assert.deepEqual(answer.result, {
    protocolVersion: "2025-06-18",
    capabilities: { tools: { listChanged: false } },
    serverInfo: server.info,
    instructions: "how to use it",
  });
  const future = (await handleMessage(server, request("initialize", { protocolVersion: "2099-01-01" }))) as { result: { protocolVersion: string } };
  assert.equal(future.result.protocolVersion, LEGACY_VERSIONS[0]);
  // The initialized notification, and any notification, gets no answer.
  assert.equal(await handleMessage(server, { jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual(await handleMessage(server, request("ping", undefined, "p")), { jsonrpc: "2.0", id: "p", result: {} });
  const listed = (await handleMessage(server, request("tools/list"))) as { result: Record<string, unknown> };
  assert.deepEqual(Object.keys(listed.result), ["tools"]);
  const called = (await handleMessage(server, request("tools/call", { name: "echo", arguments: { a: 1 } }))) as { result: Record<string, unknown> };
  assert.deepEqual(called.result, { content: [{ type: "text", text: '{"a":1}' }] });
});

test("a modern client is answered statelessly, with resultType and cache hints, and an unknown version names the supported ones", async () => {
  const discovered = (await handleMessage(server, request("server/discover", modern()))) as { result: Record<string, unknown> };
  assert.equal(discovered.result["resultType"], "complete");
  assert.deepEqual(discovered.result["supportedVersions"], ["2026-07-28"]);
  assert.deepEqual(discovered.result["capabilities"], { tools: {} });
  assert.equal(discovered.result["cacheScope"], "private");
  assert.equal(typeof discovered.result["ttlMs"], "number");
  assert.deepEqual((discovered.result["_meta"] as Record<string, unknown>)["io.modelcontextprotocol/serverInfo"], server.info);

  const listed = (await handleMessage(server, request("tools/list", modern()))) as { result: Record<string, unknown> };
  assert.equal(listed.result["resultType"], "complete");
  assert.equal(listed.result["cacheScope"], "private");
  const called = (await handleMessage(server, request("tools/call", modern({ name: "echo", arguments: {} })))) as { result: Record<string, unknown> };
  assert.equal(called.result["resultType"], "complete");

  const old = (await handleMessage(server, request("tools/list", { _meta: { [VERSION_META]: "2030-01-01" } }))) as {
    error: { code: number; data: { supported: string[]; requested: string } };
  };
  assert.equal(old.error.code, ERROR.unsupportedVersion);
  assert.equal(old.error.data.requested, "2030-01-01");
  assert.ok(old.error.data.supported.includes("2026-07-28") && old.error.data.supported.includes("2025-11-25"));
});

test("protocol errors: unknown methods and tools, bad params, batches, and messages that are not requests", async () => {
  const missing = (await handleMessage(server, request("resources/list"))) as { error: { code: number } };
  assert.equal(missing.error.code, ERROR.methodNotFound);
  const unknown = (await handleMessage(server, request("tools/call", { name: "nope" }))) as { error: { code: number; message: string } };
  assert.equal(unknown.error.code, ERROR.invalidParams);
  assert.match(unknown.error.message, /Unknown tool: nope/);
  const badArgs = (await handleMessage(server, request("tools/call", { name: "echo", arguments: [1] }))) as { error: { code: number } };
  assert.equal(badArgs.error.code, ERROR.invalidParams);
  assert.equal(((await handleMessage(server, { id: 1, method: "ping" })) as { error: { code: number } }).error.code, ERROR.invalidRequest);
  // A response the client sends gets no answer.
  assert.equal(await handleMessage(server, { jsonrpc: "2.0", id: 7, result: {} }), null);
  const batch = (await handleMessage(server, [
    request("ping", undefined, 1),
    { jsonrpc: "2.0", method: "notifications/cancelled" },
    request("ping", undefined, 2),
  ])) as unknown[];
  assert.equal(batch.length, 2);
});

test("over stdio: one message per line, a parse error answered, and the end of input ends the server once answers are out", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const written: string[] = [];
  output.on("data", (chunk: Buffer) => written.push(...chunk.toString().split("\n").filter(Boolean)));
  const done = serveStdio(server, input, output, () => undefined);
  input.write(`${JSON.stringify(request("initialize", { protocolVersion: "2025-11-25" }))}\n`);
  input.write("not json\n\n");
  input.write(`${JSON.stringify(request("tools/call", { name: "echo", arguments: { b: "x\ny" } }, 2))}\n`);
  input.end();
  await done;
  const messages = written.map((line) => JSON.parse(line) as { id: number | null; error?: { code: number } });
  assert.equal(messages.length, 3);
  assert.equal(messages.find((message) => message.id === null)?.error?.code, ERROR.parse);
  // Newlines inside values are escaped, so each message stays on one line.
  assert.ok(written.every((line) => !line.includes("\n")));
});
