# Connect an agent (MCP)

Coding agents such as Claude Code and Cursor can use Sandtable through the Model Context Protocol (MCP). An agent can read your network, its plans, ledger, topology, and permissions, and, if you allow it, change the network. Each agent connects with its own token, and you can revoke it at any time.

## Before you start

- A daemon running for your project. See [Getting started](../start/first-network.md).
- An MCP client that can start a local server. Claude Code, Cursor, Claude Desktop, VS Code, and most others can.

Sandtable's MCP server runs on your machine and talks only to your daemon. What the agent reads through it goes to the agent's model, as anything else the agent reads does, so treat it like the rest of your project.

## 1. Create a token for the agent

Open the **Agents** screen and choose **Connect an agent**. Give the agent a name, such as `claude-code`, and pick its access:

| Access | What the agent can do |
| --- | --- |
| Read | Read status, plans, logs, the ledger, topology, and permissions. It changes nothing. |
| Read and operate | Also change the network, deploy DARs, submit commands, and approve plans. Before it approves a step, it is told what the step interrupts or loses, and asked to check with you. |

Choose **Create token**. The screen shows the token and the setup your client needs. Copy it now: the token is not shown again. Sandtable keeps only a hash of it.

You can do the same from a terminal:

```bash
sandtable agents add claude-code --access read --root my-net
```

It prints the token, the command for Claude Code, and the JSON other clients take.

## 2. Add the server to your client

### Claude Code

The Agents screen shows a command like this one, with your paths and token filled in:

```bash
claude mcp add --transport stdio sandtable --env SANDTABLE_AGENT_TOKEN=sta_… -- /usr/local/bin/node --disable-warning=ExperimentalWarning /path/to/sandtable/apps/mcp/src/main.ts --root /path/to/my-net --network my-net
```

Run it in a terminal, in the folder you use Claude Code from. Claude Code keeps the server in your own settings, not in the repository. Check it with `claude mcp list`.

### Other clients

Most clients read an `mcpServers` object from a JSON file, such as `~/.cursor/mcp.json` for Cursor or `claude_desktop_config.json` for Claude Desktop. Choose **Other MCP clients** on the Agents screen to copy it:

```json
{
  "mcpServers": {
    "sandtable": {
      "command": "/usr/local/bin/node",
      "args": [
        "--disable-warning=ExperimentalWarning",
        "/path/to/sandtable/apps/mcp/src/main.ts",
        "--root",
        "/path/to/my-net",
        "--network",
        "my-net"
      ],
      "env": { "SANDTABLE_AGENT_TOKEN": "sta_…" }
    }
  }
}
```

> **Note** A file that holds a token is a secret. Keep it out of version control.

The setup names the Node that runs your daemon, so a client started from a desktop app finds it even when `node` is not on its path. It names the MCP server that comes with that daemon by its full path: `apps/mcp/src/main.ts` in a checkout, and `apps/mcp/src/main.js` inside the npm package when you run Sandtable from the installed package. The package also installs the server as the command `sandtable-mcp`.

## 3. Try it

Ask your agent something like:

- "What is running on my Canton network?" It calls `network_status`.
- "Show the last transactions on bank-a, and who saw each one." It calls `ledger_updates` and `ledger_privacy`.
- "Which parties can act as alice?" It calls `permissions_party_access`.

With operate access:

- "Add a validator called bank-c." It calls `change_network` or `network_add`, and gets a plan back.
- "Upload dars/app.dar to bank-a and bank-b." It calls `deploy_dar`.

## Changes and approvals

Every change to the network becomes a plan, as it does in the UI and the CLI. Safe steps start at once. Steps that interrupt nodes or delete data wait for approval.

An agent approves in two calls. The first call to `approve_plan` approves nothing: it lists each step with what it interrupts or loses, and returns a short confirmation code. The agent is told to tell you, and to call again with the code only once you agree. The code covers the plan, its revision, and the steps, so an approval always matches what you were told.

Most MCP clients also ask you before an agent runs a tool that changes things.

## What the agent can use

- **Core tools**: `network_status`, `network_env`, `mint_token`, `list_plans`, `get_plan`, `unit_logs`, `change_network`, `plan_from_spec`, `approve_plan`, `decide_step`, and `cancel_plan`. `network_env` gives the [connection contract](../apps/connect.md) as JSON, a dotenv file, or shell lines. `network_status` and `network_env` take `app`, for one app's validators and its part of the contract, and so does every tool that lists things, as the CLI's `--app` does. `mint_token` gives a Ledger API token for a user on a unit, so it is offered only to agents with operate access: a token carries that user's rights.
- **One tool per CLI command** of each feature, such as `deploy_dar` for `sandtable deploy dar`, `ledger_updates` for `sandtable updates`, and `network_add` for `sandtable add`.

An agent with read access is offered only the tools that read. The [MCP tools reference](tools.md) lists every tool and its arguments.

When the agent connects, the server also tells it what Sandtable is: that the network is declared in `sandtable.json` and its app specs, including a party hosted on several validators, that every change becomes a plan and how approvals work, that the wallet's connections and transactions are yours to approve on the Wallet screen, and the access its token has.

## When something goes wrong

The agent reads what went wrong from the tool's answer, and usually tells you.

| The agent says | What to do |
| --- | --- |
| No Sandtable daemon is running | Start the daemon for your project. The server finds it again on the next call. |
| Sandtable did not accept this agent's token | The token was revoked, or mistyped. Connect the agent again and update the token in your client. |
| Sandtable refused (forbidden): … has read access | The agent asked for a change with read access. Connect it again with operate access if you want it to. |
| The server does not start: `SANDTABLE_AGENT_TOKEN is not set` | The client does not pass the token. Check the `env` part of its setup. |

## How it works

- The MCP server is `apps/mcp`. Your client starts it and talks to it over standard input and output. It speaks every current version of MCP.
- On every call it reads `.sandtable/<network>/daemon.json` to find the daemon, so a daemon restarted on another port is found again. It calls the daemon's [HTTP API](../api/guide.md) with the agent's token, never your session token.
- The daemon checks the token and holds the agent to its access. See [Agent access and tokens](access.md).
