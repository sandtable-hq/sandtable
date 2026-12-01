// The agents feature's routes. Every one is for the person's own session: an agent never lists,
// adds, or revokes agents, whatever its access.

import { route, type NoParams } from "@sandtable/model";
import type { AddAgentRequest, AddedAgent, AgentList, RevokedAgent } from "./types.ts";

export const AGENTS_FEATURE = "agents";

export const agentRoutes = {
  list: route<NoParams, undefined, AgentList>("GET", "/api/agents", "session"),
  add: route<NoParams, AddAgentRequest, AddedAgent>("POST", "/api/agents", "session"),
  revoke: route<{ name: string }, undefined, RevokedAgent>("DELETE", "/api/agents/:name", "session"),
} as const;
