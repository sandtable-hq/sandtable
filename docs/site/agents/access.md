# Agent access and tokens

Each agent has its own token with one of two access levels. You create and revoke tokens; agents never can.

## Access levels

| Access | Reaches |
| --- | --- |
| Read | Every route that reads: network status, plans, logs, the ledger, topology, permission checks, and the connection contract without its admin tokens (`GET /api/env/public`). |
| Read and operate | Also every route that changes something: the network, DARs, parties, users, rights, commands, and plan approvals. And anything that hands out a ledger token: minting one for a user, which carries that user's rights, and the full connection contract (`GET /api/env`), whose admin tokens act with every right on their participants. |

Neither level reaches the routes for your own session only, such as managing agents. A call an agent may not make is refused with `403 forbidden`, and the agent is told why.

## Manage agents

On the **Agents** screen:

- **Connect an agent** creates a token and shows the setup for the agent's MCP client. See [Connect an agent (MCP)](mcp.md).
- The list shows each agent's access, the last four characters of its token, when it was added, and when the daemon last let it in.
- **Revoke** disconnects the agent at once. Its next call is refused, and its MCP setup stops working until you connect it again with a new token.

From a terminal:

```bash
npx sandtable agents --root my-net
```

```bash
npx sandtable agents add cursor --access operate --root my-net
```

```bash
npx sandtable agents revoke cursor --root my-net
```

To change an agent's access, revoke it and add it again.

## Where tokens live

- A token starts with `sta_`. It is shown once, when you add the agent.
- Sandtable keeps `.sandtable/<network>/agents.json`, readable only by you, with each agent's name, access, creation time, and a SHA-256 hash of its token. The token itself is never written.
- Everything under `.sandtable/` is ignored by git.
- If `agents.json` cannot be read, no agent is let in, and the file is left as it is. The Agents screen says what is wrong. Fix the file, or remove it to start with no agents.

## What the daemon records

The daemon's log has a line for every change an agent makes, such as `agent claude-code: POST /api/deploy/dars`. Reads are not logged.

## Limits

Tokens keep a well-behaved agent to what you allowed. They are not a wall against programs running as you: any such program can read Sandtable's files, including the session token. Give agents the access their task needs, and remember that this network uses public demo credentials and never holds real value.

## For contributors

- Each route says who may call it, with the third argument of `route()` in a feature's `shared/routes.ts`: `"read"`, `"change"`, or `"session"`. Without it, a GET is `read` and any other method is `change`. A POST that only reads, such as a query with a body, declares `"read"`.
- A feature's CLI commands become MCP tools by themselves, named `<feature>_<command>`. Commands whose route is `"session"` never become tools.
- Agent access lives in two folders: `features/agents` (tokens, routes, screen, CLI commands) and `apps/mcp` (the MCP server). Delete both to remove agent access: the daemon then lets in only your session.
