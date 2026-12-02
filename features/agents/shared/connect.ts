// The setup an MCP client needs: the command for Claude Code, and the JSON most other clients read
// (Cursor, Claude Desktop, VS Code, and others take the same "mcpServers" shape).

import type { McpLaunch } from "./types.ts";

export const MCP_SERVER_NAME = "sandtable";

// A word as a POSIX shell reads it: plain when it can be, otherwise in single quotes.
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_/.,:=@%+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

// `claude mcp add`, in the order Claude Code's own example gives: the name, then `--env`, then the
// command after `--`. `--env` takes several values, so a name after it is read as one more and the
// command fails with "Invalid environment variable format" (checked with Claude Code on
// 2026-12-02). Claude Code keeps the server in the person's own settings, not in the repository.
export function claudeCodeCommand(launch: McpLaunch, token: string): string {
  return ["claude", "mcp", "add", "--transport", "stdio", launch.serverName, "--env", `${launch.tokenEnv}=${token}`, "--", launch.command, ...launch.args]
    .map(shellWord)
    .join(" ");
}

export function mcpServersJson(launch: McpLaunch, token: string): string {
  const server = { command: launch.command, args: launch.args, env: { [launch.tokenEnv]: token } };
  return JSON.stringify({ mcpServers: { [launch.serverName]: server } }, null, 2);
}

// The placeholder shown where the token goes, once it is no longer shown.
export const TOKEN_PLACEHOLDER = "<token>";
