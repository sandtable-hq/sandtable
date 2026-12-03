# @sandtable/mcp

`sandtable-mcp`: Sandtable as an MCP server over stdio, for coding agents. It is a client of the daemon's control API, like the CLI, and uses an agent's own token, never the session token.

```
SANDTABLE_AGENT_TOKEN=<token> node apps/mcp/src/main.ts --root <project> [--network <name>] [--spec <file>]
node apps/mcp/src/main.ts --docs-only
```

`sandtable mcp` runs it too, with the arguments it is given, so an installed Sandtable's setup can name the `sandtable` command.

With `--docs-only`, the server offers the documentation tools alone, with `DOCS_ONLY_INSTRUCTIONS` as its instructions, and needs no project, daemon, or token: `createSandtableServer` is given no client, so it never asks a daemon who the caller is. It is for someone learning Sandtable with an agent before they have a network. It refuses `--root`, `--network`, and `--spec`.

Get a token, and the exact setup for your MCP client, from the Agents screen or `sandtable agents add <name>` (see `features/agents`). The client starts the server itself. The token is read from the environment, never from the arguments. The server finds the project's daemon on every call, through `.sandtable/<network>/daemon.json`, so a restarted daemon is found again.

## Tools

- **Core tools**, written in `src/tools.ts`: `network_status`, `network_env` (the connection contract as JSON, or with `format` the dotenv file or shell lines `sandtable env` writes), `mint_token` (a Ledger API token for a user on a unit, from `POST /api/tokens`, whose access is change: a token carries the user's rights), `list_plans`, `get_plan`, `unit_logs`, `change_network`, `plan_from_spec`, `approve_plan`, `decide_step`, `cancel_plan`.
- **Documentation tools**, in `src/docs.ts`: `docs_search` and `docs_read`, over the `docs/site` pages of the tree the server runs from (`install.docsPages`: the checkout's, or the package's copy). `docs_read` without a page lists every page; with a page it answers the page's Markdown, or one section by its anchor, with links to other pages written as `page#section`. `docs_search` answers the sections that hold every word, and when none does, those with the most of the question's telling words; generated reference pages count half, so their long listings do not crowd out the page about a thing. They read files only, so they answer with no daemon running. Search and the site model come from `packages/doc-pages`, which the docs site uses too.
- **Feature tools**, one per CLI command a feature declares in its `shared/` folder, named `<feature>_<command>` (`deploy dar` is `deploy_dar`, `add` of the network feature is `network_add`). Their arguments are read the way the CLI reads them. A new feature command becomes a tool with no change here. Where a command's text names a flag that is one of its arguments, such as "Without --unit", the tool's text names the argument instead ("Without unit"), since that is what the agent passes.

The handshake's instructions (`INSTRUCTIONS` in `src/server.ts`) tell the agent what Sandtable is, where the network is declared, how plans and approvals work, to look things up with the documentation tools before guessing, that the wallet's approvals are the person's, and the access its token has.

`tools/list` offers the tools the agent's access allows (it asks the daemon through `GET /api/access`). Routes for the person's own session are never tools.

`approve_plan` approves nothing on its first call: it states what each step interrupts or loses and returns a confirmation code, which a second call must repeat. The code covers the plan, its spec revision, and the steps, so an approval always matches what the person was told.

A tool that fails answers why, as text with `isError`, so the model can tell the person or try again: no daemon running, a token that was revoked, an access level that does not allow the call, or the daemon's own error. Long answers are cut at 100,000 characters.

## Protocol

Written by hand in `src/protocol.ts`: JSON-RPC 2.0, one message per line, tools only. It serves both eras of MCP:

- Clients that open with `initialize` get the handshake of versions 2025-11-25, 2025-06-18, 2025-03-26, and 2024-11-05.
- Requests that name version 2026-07-28 in `_meta` are answered statelessly, `server/discover` included, with `resultType`, `ttlMs`, and `cacheScope: "private"`. Another version gets error -32022 with the versions supported.

Only JSON-RPC messages go to stdout. Diagnostics go to stderr. The server exits when stdin closes.

## Tests

`test/protocol.test.ts`, `test/tools.test.ts`, and `test/docs.test.ts` run in memory; the last also reads every page of the real documentation whole and by each section. `test/e2e.test.ts` starts a real daemon on the services' fakes with the agents feature, adds agents through its API, and starts this server exactly as the setup it hands out says. No Docker.
