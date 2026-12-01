# features/agents

Agent access: coding agents, such as Claude Code or Cursor, use Sandtable through MCP, each with its own token. The MCP server itself is `apps/mcp`.

## What it offers

- **The Agents screen** (`/agents`): connect an agent, which creates its token and shows the setup its MCP client needs (a `claude mcp add` command, or the `mcpServers` JSON other clients take), once. The list shows each agent's access and when the daemon last let it in. Revoking a token disconnects its agent at once.
- **CLI:** `sandtable agents`, `sandtable agents add <name> [--access read|operate]`, `sandtable agents revoke <name>`.
- **Routes** under `/api/agents`, for the person's own session only: an agent never lists, adds, or revokes agents.

## Access

| Access | May call |
| --- | --- |
| `read` (default) | Routes whose access is `read`: every GET, and POSTs that only read, such as ledger pages and permission checks |
| `operate` | Also routes whose access is `change`: changing the network, deploying, submitting commands, approving plans |

The daemon enforces it (model `callerMay`), from the access each route declares (model `ROUTE_ACCESS`, `route(method, path, access)`). A route declared `session` is never reachable by an agent.

## How it works

- Tokens are `sta_` and 32 random bytes. The feature keeps `.sandtable/<network>/agents.json`, owner-only, with each agent's name, access, creation time, and the sha256 of its token, never the token.
- The module's `credentials.verify` answers the daemon from memory for every request whose token is not the session's. A file that cannot be read lets nobody in and is never overwritten.
- The setup starts the MCP server's entry with the Node that runs the daemon, `--root` the project directory and `--network` its name, and the token in `SANDTABLE_AGENT_TOKEN`. The feature finds the MCP server through `@sandtable/install`: `apps/mcp/src/main.ts` in a checkout, and the compiled `apps/mcp/src/main.js` of the installed npm package when the daemon runs from it.
- The daemon logs every change an agent makes: `agent <name>: <method> <path>`.

Tokens keep a well-behaved agent to what the person allowed. Any program running as the person can read Sandtable's files, so they are no boundary against the person's own programs.

## Disconnecting

- One agent: revoke its token on the Agents screen or with `sandtable agents revoke <name>`.
- Every agent: remove `features/agents`. The daemon then lets in only the person's session. `apps/mcp` can go with it; nothing else refers to either.
