// The agents feature's CLI commands. They use the person's session, as every agent route requires.

import type { CliCommand } from "@sandtable/model";
import { agentRoutes } from "./routes.ts";

export const cliCommands: CliCommand[] = [
  {
    name: "agents",
    summary: "List the agents that may use Sandtable through MCP, with their access and when each was last let in",
    route: agentRoutes.list,
    arguments: [],
  },
  {
    name: "agents add",
    summary: "Give an agent its own token. Prints the token once, with the command that connects Claude Code and the JSON other MCP clients take",
    route: agentRoutes.add,
    arguments: [
      {
        name: "name",
        description: "A name for the agent, such as claude-code: lowercase letters, digits, and hyphens",
        required: true,
        in: "body",
        kind: "string",
      },
      {
        name: "access",
        description: "read (the default): status, plans, logs, the ledger, topology, permissions. operate: also change the network, deploy, submit, approve",
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "agents revoke",
    summary: "Revoke an agent's token. It loses access at once, and its MCP server stops working until it is added again",
    route: agentRoutes.revoke,
    arguments: [{ name: "name", description: "The agent", required: true, in: "path", kind: "string" }],
  },
];
