// What the agents feature serves. An agent is a name, an access level, and a token. The token is
// shown once, when the agent is added, and the daemon keeps only its hash.

import { z } from "zod";
import { AGENT_ACCESS, type AgentAccess } from "@sandtable/model";

// Lowercase letters, digits, and hyphens, starting with a letter: "claude-code", "cursor".
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export const AddAgentRequestSchema = z.strictObject({
  name: z.string().regex(AGENT_NAME, "Use lowercase letters, digits, and hyphens, starting with a letter, at most 40 characters"),
  // Read unless the person asks for more.
  access: z.enum(AGENT_ACCESS).optional(),
});
export type AddAgentRequest = z.infer<typeof AddAgentRequestSchema>;

export interface AgentInfo {
  name: string;
  access: AgentAccess;
  createdAt: string;
  // When the daemon last let the agent in, since it started. Null when it has not.
  lastUsedAt: string | null;
  // The token's last four characters, to tell tokens apart.
  tokenHint: string;
}

// How an MCP client starts Sandtable's MCP server for this network: a program and its
// arguments. The token travels in the environment variable `tokenEnv`, never in the arguments.
export interface McpLaunch {
  command: string;
  args: string[];
  tokenEnv: string;
  // The name to register the server under in the client.
  serverName: string;
}

export interface AgentList {
  agents: AgentInfo[];
  // Null when the MCP server cannot be found next to this daemon.
  launch: McpLaunch | null;
  // Why the agents file cannot be read. While it cannot, no agent is let in and none can be added.
  problem: string | null;
}

export interface AddedAgent {
  agent: AgentInfo;
  // Shown this once. The daemon keeps only its hash.
  token: string;
  launch: McpLaunch | null;
  // Ready to paste, with the token in them. Null without a launch.
  setup: { claudeCode: string; json: string } | null;
}

export interface RevokedAgent {
  revoked: AgentInfo;
}
