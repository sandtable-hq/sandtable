// Where Sandtable's MCP server is, so the setup the person copies starts it with the Node that
// runs this daemon (an MCP client started from a desktop app may not have node on its PATH).

import { stat } from "node:fs/promises";
import { install } from "@sandtable/install";
import { AGENT_TOKEN_ENV } from "@sandtable/model";
import { MCP_SERVER_NAME } from "../shared/connect.ts";
import type { McpLaunch } from "../shared/types.ts";

// The MCP server's entry file, or null when it is not there: apps/mcp/src/main.ts in a checkout, its
// compiled main.js in the installed package (packages/install). `entry` is for tests.
export async function findMcpEntry(entry: string = install.mcpMain): Promise<string | null> {
  try {
    return (await stat(entry)).isFile() ? entry : null;
  } catch {
    return null;
  }
}

// `--network` names the network, so a spec file with another name than sandtable.json is found.
export function launchFor(entry: string, project: { root: string; network: string | null }, node = process.execPath): McpLaunch {
  return {
    command: node,
    args: ["--disable-warning=ExperimentalWarning", entry, "--root", project.root, ...(project.network === null ? [] : ["--network", project.network])],
    tokenEnv: AGENT_TOKEN_ENV,
    serverName: MCP_SERVER_NAME,
  };
}
