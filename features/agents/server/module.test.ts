import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { RouteError, type RegisteredRoute, type ServerContext } from "@sandtable/model";
import { agentRoutes } from "../shared/routes.ts";
import type { AddedAgent, AgentList, RevokedAgent } from "../shared/types.ts";
import agents, { createAgentsModule } from "./index.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

function contextAt(dir: string, logs: string[]): ServerContext {
  return {
    paths: { specDir: "/projects/net", stateDir: dir },
    network: { spec: async () => ({ name: "demo" }) } as unknown as ServerContext["network"],
    nodes: {} as ServerContext["nodes"],
    collectors: {} as ServerContext["collectors"],
    events: { publish: () => undefined },
    log: (message) => logs.push(message),
  };
}

function callOf(routes: RegisteredRoute[], ctx: ServerContext) {
  return async <T>(method: string, path: string, params: Record<string, string> = {}, body?: unknown): Promise<T> => {
    const found = routes.find((route) => route.method === method && route.path === path);
    assert.ok(found, `${method} ${path}`);
    const parsed = found.body === undefined ? undefined : found.body.parse(body);
    return (await found.handle({ params, body: parsed, query: {}, signal: new AbortController().signal }, ctx)) as T;
  };
}

test("the module is named agents, serves its routes for the session only, and lets in the agents it added", async () => {
  assert.equal(agents.name, "agents");
  assert.deepEqual(
    agents.routes.map((route) => `${route.method} ${route.path} ${route.access}`).sort(),
    Object.values(agentRoutes)
      .map((route) => `${route.method} ${route.path} session`)
      .sort(),
  );

  const dir = await mkdtemp(join(tmpdir(), "st-agents-module-"));
  dirs.push(dir);
  const logs: string[] = [];
  const module = createAgentsModule({ mcpEntry: "/repo/apps/mcp/src/main.ts", node: "/bin/node", newToken: () => "sta_fixed-token-1234" });
  const ctx = contextAt(dir, logs);
  await module.init?.(ctx);
  const call = callOf(module.routes, ctx);

  const added = await call<AddedAgent>("POST", agentRoutes.add.path, {}, { name: "claude-code" });
  assert.equal(added.agent.access, "read");
  assert.equal(added.token, "sta_fixed-token-1234");
  assert.deepEqual(added.launch, {
    command: "/bin/node",
    args: ["--disable-warning=ExperimentalWarning", "/repo/apps/mcp/src/main.ts", "--root", "/projects/net", "--network", "demo"],
    tokenEnv: "SANDTABLE_AGENT_TOKEN",
    serverName: "sandtable",
  });
  assert.match(added.setup?.claudeCode ?? "", /claude mcp add --transport stdio sandtable --env SANDTABLE_AGENT_TOKEN=sta_fixed-token-1234 -- \/bin\/node/);
  assert.deepEqual(module.credentials?.verify("sta_fixed-token-1234"), { name: "claude-code", access: "read" });
  assert.ok(logs.includes("agent claude-code added, with read access"));

  await assert.rejects(
    call("POST", agentRoutes.add.path, {}, { name: "claude-code" }),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request",
  );
  const list = await call<AgentList>("GET", agentRoutes.list.path);
  assert.deepEqual(
    list.agents.map((agent) => agent.name),
    ["claude-code"],
  );
  assert.equal(list.problem, null);
  assert.ok(list.launch !== null);

  const revoked = await call<RevokedAgent>("DELETE", agentRoutes.revoke.path, { name: "claude-code" });
  assert.equal(revoked.revoked.name, "claude-code");
  assert.equal(module.credentials?.verify("sta_fixed-token-1234"), null);
  await assert.rejects(
    call("DELETE", agentRoutes.revoke.path, { name: "claude-code" }),
    (error: unknown) => error instanceof RouteError && error.code === "not-found",
  );
});

test("without the MCP server next to it, agents are still added, and the setup says nothing it cannot back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-agents-module-"));
  dirs.push(dir);
  const module = createAgentsModule({ mcpEntry: null });
  const ctx = contextAt(dir, []);
  await module.init?.(ctx);
  const added = await callOf(module.routes, ctx)<AddedAgent>("POST", agentRoutes.add.path, {}, { name: "bot", access: "operate" });
  assert.equal(added.launch, null);
  assert.equal(added.setup, null);
  assert.equal(added.agent.access, "operate");
});

test("the MCP server is the one of the repository or installed package this daemon runs from, and a missing one is none", async () => {
  const { findMcpEntry } = await import("./launch.ts");
  const { install } = await import("@sandtable/install");
  assert.equal(await findMcpEntry(), install.mcpMain);
  assert.match((await findMcpEntry()) ?? "", /apps\/mcp\/src\/main\.ts$/);
  assert.equal(await findMcpEntry(join(install.root, "apps", "mcp", "src", "main.js")), null, "a checkout holds no compiled entry");
});
