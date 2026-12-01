import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_TOKEN_ENV } from "@sandtable/model";
import { cliCommands } from "./cli.ts";
import { MCP_SERVER_NAME, claudeCodeCommand, mcpServersJson, shellWord } from "./connect.ts";
import { agentRoutes } from "./routes.ts";
import { AddAgentRequestSchema } from "./types.ts";

const launch = {
  command: "/usr/local/bin/node",
  args: ["--disable-warning=ExperimentalWarning", "/Users/me/My Repo/apps/mcp/src/main.ts", "--root", "/Users/me/net", "--network", "demo"],
  tokenEnv: AGENT_TOKEN_ENV,
  serverName: MCP_SERVER_NAME,
};

test("the Claude Code command quotes what the shell would split, and carries the token in the environment", () => {
  assert.equal(shellWord("plain/path-1.ts"), "plain/path-1.ts");
  assert.equal(shellWord("My Repo"), "'My Repo'");
  assert.equal(shellWord("it's"), "'it'\\''s'");
  assert.equal(
    claudeCodeCommand(launch, "sta_abc"),
    "claude mcp add --transport stdio --env SANDTABLE_AGENT_TOKEN=sta_abc sandtable -- /usr/local/bin/node --disable-warning=ExperimentalWarning '/Users/me/My Repo/apps/mcp/src/main.ts' --root /Users/me/net --network demo",
  );
});

test("the JSON other MCP clients take", () => {
  assert.deepEqual(JSON.parse(mcpServersJson(launch, "sta_abc")), {
    mcpServers: { sandtable: { command: launch.command, args: launch.args, env: { SANDTABLE_AGENT_TOKEN: "sta_abc" } } },
  });
});

test("every route is for the person's own session, and the CLI commands call them", () => {
  for (const route of Object.values(agentRoutes)) assert.equal(route.access, "session", route.path);
  assert.deepEqual(
    cliCommands.map((command) => command.name),
    ["agents", "agents add", "agents revoke"],
  );
  assert.ok(cliCommands.every((command) => command.route.path.startsWith("/api/agents")));
});

test("names are short lowercase words, and access is read unless asked", () => {
  assert.ok(AddAgentRequestSchema.safeParse({ name: "claude-code" }).success);
  assert.equal(AddAgentRequestSchema.parse({ name: "cursor" }).access, undefined);
  assert.ok(AddAgentRequestSchema.safeParse({ name: "bot", access: "operate" }).success);
  for (const name of ["Claude", "1bot", "a b", "x".repeat(41), ""]) assert.equal(AddAgentRequestSchema.safeParse({ name }).success, false, name);
  assert.equal(AddAgentRequestSchema.safeParse({ name: "bot", access: "admin" }).success, false);
});
