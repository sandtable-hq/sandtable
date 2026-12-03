// The MCP server as an MCP client starts it, with the setup the agents feature hands out, against a
// real daemon on the services' fakes. No Docker.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { after, test } from "node:test";
import type { AgentAccess } from "@sandtable/model";
import { createDaemon, type Daemon } from "../../daemon/src/index.ts";
import { createAgentsModule } from "../../../features/agents/server/index.ts";
import type { AddedAgent } from "../../../features/agents/shared/index.ts";
import { harness, type Harness } from "../../../packages/services/test/fakes.ts";

const SESSION = "mcp-test-session-token-0123456789";
const ENTRY = resolve(import.meta.dirname, "../src/main.ts");

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function startDaemon(): Promise<{ h: Harness; daemon: Daemon; url: string }> {
  const h = await harness();
  const daemon = createDaemon({
    root: h.dir,
    layout: h.ctx.layout,
    kinds: h.ctx.kinds,
    driver: h.ctx.driver,
    nodes: h.ctx.nodes,
    tokens: h.ctx.tokens,
    stack: async () => h.ctx.stack,
    upstreamDir: () => "/upstream",
    webDist: null,
    token: SESSION,
    modules: [createAgentsModule({ mcpEntry: ENTRY })],
    network: { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 },
    superviseIntervalMs: 0,
    log: () => undefined,
  });
  const info = await daemon.start();
  cleanups.push(async () => {
    await daemon.stop();
    await h.cleanup();
  });
  return { h, daemon, url: info.url };
}

async function session<T>(url: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { Authorization: `Bearer ${SESSION}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${await response.clone().text()}`);
  return (await response.json()) as T;
}

interface Answer {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

// Starts the server the way the setup says, sends each message, and returns the answers by id once
// stdin closes and the server exits.
async function converse(
  added: AddedAgent,
  messages: unknown[],
  env: Record<string, string> = {},
): Promise<{ answers: Map<number, Answer>; code: number | null; stderr: string }> {
  assert.ok(added.launch !== null);
  const child = spawn(added.launch.command, added.launch.args, {
    env: { PATH: process.env["PATH"] ?? "", [added.launch.tokenEnv]: added.token, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.end();
  const code = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  const answers = new Map<number, Answer>();
  for (const line of stdout.split("\n").filter(Boolean)) {
    const answer = JSON.parse(line) as Answer;
    answers.set(answer.id, answer);
  }
  return { answers, code, stderr };
}

const call = (id: number, name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});
const toolsOf = (answer: Answer | undefined): { name: string }[] => (answer?.result?.["tools"] as { name: string }[] | undefined) ?? [];
const textOf = (answer: Answer | undefined): string => (answer?.result?.["content"] as { text: string }[] | undefined)?.[0]?.text ?? "";

async function add(url: string, name: string, access: AgentAccess): Promise<AddedAgent> {
  return session<AddedAgent>(url, "POST", "/api/agents", { name, access });
}

test("an agent connects with the setup it was given, sees the tools its access allows, and loses access when revoked", { timeout: 60_000 }, async () => {
  const { h, url } = await startDaemon();
  const reader = await add(url, "reader", "read");
  assert.match(reader.token, /^sta_/);
  assert.ok(reader.setup?.claudeCode.includes(`SANDTABLE_AGENT_TOKEN=${reader.token}`));
  assert.deepEqual(reader.launch?.args.slice(-4), ["--root", h.dir, "--network", "demo"]);

  const first = await converse(reader, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    call(3, "network_status"),
    call(4, "plan_from_spec"),
    call(5, "ledger_collectors"),
  ]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(String(first.answers.get(1)?.result?.["instructions"]), /agent reader, with read access/);
  const names = toolsOf(first.answers.get(2)).map((tool) => tool.name);
  assert.ok(names.includes("network_status") && names.includes("ledger_tx") && names.includes("permissions_users"), names.join(", "));
  // Read access is offered no tool that changes things, and no tool of the agents feature.
  for (const hidden of ["change_network", "approve_plan", "deploy_dar", "network_remove", "agents", "agents_add", "agents_revoke"])
    assert.ok(!names.includes(hidden), hidden);
  assert.equal(JSON.parse(textOf(first.answers.get(3))).name, "demo");
  // A tool it was not offered is refused by the daemon, with the reason.
  assert.equal(first.answers.get(4)?.result?.["isError"], true);
  assert.match(textOf(first.answers.get(4)), /refused \(forbidden\).*read access/s);
  // A feature's tool reaches the feature's route: this daemon has no ledger feature, so it is not found.
  assert.match(textOf(first.answers.get(5)), /not-found/);

  // Operate access is offered the changing tools; approving states what it does first.
  const operator = await add(url, "operator", "operate");
  const second = await converse(operator, [
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
    call(2, "plan_from_spec"),
  ]);
  const offered = toolsOf(second.answers.get(1)).map((tool) => tool.name);
  assert.ok(offered.includes("change_network") && offered.includes("approve_plan") && offered.includes("deploy_dar"));
  assert.equal(second.answers.get(1)?.result?.["resultType"], "complete");
  assert.ok(!second.answers.get(2)?.result?.["isError"], textOf(second.answers.get(2)));
  const planId = /"id": "(plan-[^"]+)"/.exec(textOf(second.answers.get(2)))?.[1];
  assert.ok(planId !== undefined, textOf(second.answers.get(2)));
  const third = await converse(operator, [call(1, "approve_plan", { plan: planId })]);
  assert.match(textOf(third.answers.get(1)), /Nothing is approved yet|Nothing in plan/);

  // The daemon recorded when each agent was last used.
  const listed = await session<{ agents: { name: string; lastUsedAt: string | null }[] }>(url, "GET", "/api/agents");
  assert.ok(listed.agents.every((agent) => agent.lastUsedAt !== null));

  // Revoked: the next call says the token is no longer accepted.
  await session(url, "DELETE", "/api/agents/reader");
  const revoked = await converse(reader, [call(1, "network_status")]);
  assert.equal(revoked.answers.get(1)?.result?.["isError"], true);
  assert.match(textOf(revoked.answers.get(1)), /did not accept this agent's token/);
});

test("without a token the server does not start, and says how to get one", { timeout: 30_000 }, async () => {
  const { url } = await startDaemon();
  const agent = await add(url, "tokenless", "read");
  const run = await converse(agent, [], { [agent.launch?.tokenEnv ?? "SANDTABLE_AGENT_TOKEN"]: "" });
  assert.equal(run.code, 2);
  assert.match(run.stderr, /SANDTABLE_AGENT_TOKEN is not set/);
});

test("with no daemon running, tools say so and how to start one", { timeout: 30_000 }, async () => {
  const { url, daemon } = await startDaemon();
  const agent = await add(url, "early", "read");
  await daemon.stop();
  const run = await converse(agent, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, call(2, "network_status")]);
  assert.equal(run.code, 0, run.stderr);
  assert.ok(toolsOf(run.answers.get(1)).length > 10);
  assert.match(textOf(run.answers.get(2)), /No Sandtable daemon is running for network demo/);
});

// Starts a command with no token in its environment, sends each message, and returns the answers by id.
async function run(command: string, args: string[], messages: unknown[]): Promise<{ answers: Map<number, Answer>; code: number | null; stderr: string }> {
  const child = spawn(command, args, { env: { PATH: process.env["PATH"] ?? "" }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.end();
  const code = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  const answers = new Map<number, Answer>();
  for (const line of stdout.split("\n").filter(Boolean)) {
    const answer = JSON.parse(line) as Answer;
    answers.set(answer.id, answer);
  }
  return { answers, code, stderr };
}

const LEARN = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  call(3, "docs_read", { page: "concepts/seed", section: "a-party-on-several-validators" }),
  call(4, "docs_search", { query: "alsoOn" }),
];

test("--docs-only needs no project, daemon, or token, and offers the documentation tools alone, also through sandtable mcp", { timeout: 30_000 }, async () => {
  const node = process.execPath;
  const flags = ["--disable-warning=ExperimentalWarning"];
  const cli = resolve(import.meta.dirname, "../../cli/src/main.ts");
  for (const [command, args] of [
    [node, [...flags, ENTRY, "--docs-only"]],
    [node, [...flags, cli, "mcp", "--docs-only"]],
  ] as const) {
    const result = await run(command, [...args], LEARN);
    assert.equal(result.code, 0, result.stderr);
    assert.match(String(result.answers.get(1)?.result?.["instructions"]), /runs with --docs-only/);
    assert.deepEqual(
      toolsOf(result.answers.get(2)).map((item) => item.name),
      ["docs_search", "docs_read"],
    );
    assert.match(textOf(result.answers.get(3)), /alsoOn/);
    assert.match(textOf(result.answers.get(4)), /a-party-on-several-validators/);
  }
  const mixed = await run(node, [...flags, ENTRY, "--docs-only", "--root", "/somewhere"], []);
  assert.equal(mixed.code, 2);
  assert.match(mixed.stderr, /takes no project/);
  const tokenless = await run(node, [...flags, ENTRY, "--root", "/somewhere"], []);
  assert.equal(tokenless.code, 2);
  assert.match(tokenless.stderr, /start the server with --docs-only/);
});
