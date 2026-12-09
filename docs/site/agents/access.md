# Agent access and tokens

Each agent has its own token with one of two access levels. You create and revoke the tokens, and an agent never can.

## Access levels

| Access | Reaches |
| --- | --- |
| Read | Every route that reads: network status, plans, logs, the ledger, topology, permission checks, and the connection contract without its admin tokens (`GET /api/env/public`). |
| Read and operate | Also every route that changes something: the network, DARs, parties, users, rights, commands, and plan approvals. It also reaches anything that hands out a ledger token: minting one for a user, which carries that user's rights, and the full connection contract (`GET /api/env`), whose admin tokens act with every right on their participants. |

Some routes are for your own session only, such as managing agents and destroying a network, and neither level reaches them. When an agent makes a call it may not make, the daemon refuses it with `403 forbidden` and tells the agent why.

## Manage agents

On the **Agents** screen:

- **Connect an agent** creates a token and shows the setup for the agent's MCP client. See [Connect an agent (MCP)](mcp.md).
- The list shows each agent's access, the last four characters of its token, when it was added, and when the daemon last let it in.
- **Revoke** disconnects the agent at once. Its next call is refused, and its MCP setup stops working until you connect it again with a new token.

From a terminal:

```bash
sandtable agents --root my-net
```

```bash
sandtable agents add cursor --access operate --root my-net
```

```bash
sandtable agents revoke cursor --root my-net
```

To change an agent's access, revoke it and add it again.

## Where tokens live

- A token starts with `sta_` and is shown once, when you add the agent.
- Sandtable keeps `.sandtable/<network>/agents.json`, readable only by you, with each agent's name, access, creation time, and a SHA-256 hash of its token. The token itself is never written.
- Git ignores everything under `.sandtable/`.
- If `agents.json` cannot be read, the daemon lets no agent in and leaves the file as it is, and the Agents screen says what is wrong. Fix the file, or remove it to start with no agents.

## What the daemon records

The daemon's log has a line for every change an agent makes, such as `agent claude-code: POST /api/deploy/dars`, and no line for reads.

## Limits

Tokens keep a well-behaved agent to what you allowed, but they do not stop programs running as you, because any such program can read Sandtable's files, including the session token. Give agents the access their task needs, and remember that this network uses public demo credentials and never holds real value.

## For contributors

- Each route says who may call it with the third argument of `route()` in a feature's `shared/routes.ts`, which is `"read"`, `"change"`, or `"session"`. Without that argument, a GET is `read` and any other method is `change`, so a POST that only reads, such as a query with a body, declares `"read"`.
- A feature's CLI commands become MCP tools by themselves, named `<feature>_<command>`, except commands whose route is `"session"`, which never become tools.
- Agent access lives in two folders: `features/agents` (tokens, routes, screen, CLI commands) and `apps/mcp` (the MCP server). To remove agent access, delete both, and the daemon then lets in only your session.
