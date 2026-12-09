# Connect an agent (MCP)

Coding agents such as Claude Code and Cursor can use Sandtable through the Model Context Protocol (MCP). An agent can read your network, its plans, ledger, topology, and permissions, and, if you allow it, change the network. Each agent connects with its own token, and you can revoke it at any time.

## Learn Sandtable with an agent

To ask an agent about Sandtable before you have a network, start the server with `--docs-only`. It offers only `docs_search` and `docs_read`, over the documentation of the Sandtable you installed, and needs no network, daemon, or token. For Claude Code:

```bash
claude mcp add --transport stdio sandtable-docs -- sandtable mcp --docs-only
```

For Cursor, Claude Desktop, and other clients that read an `mcpServers` object:

```json
{
  "mcpServers": {
    "sandtable-docs": { "command": "sandtable", "args": ["mcp", "--docs-only"] }
  }
}
```

A client started from a desktop app may not find `sandtable` or `node` on its path. If it says so, give both in full: `"command"` is the output of `which node`, and `"args"` starts with the output of `which sandtable`, followed by `"mcp"` and `"--docs-only"`. In a checkout, where `sandtable` is an alias, `"command"` is `node` and `"args"` are `"--disable-warning=ExperimentalWarning"`, the full path of `apps/mcp/src/main.ts`, and `"--docs-only"`.

Once you have a network, connect the agent to it with its own token, as the rest of this page describes. That server has the documentation tools too, so you can then remove `sandtable-docs`.

## Before you start

- A daemon running for your project. See [Getting started](../start/first-network.md).
- An MCP client that can start a local server. Claude Code, Cursor, Claude Desktop, VS Code, and most others can.

Sandtable's MCP server runs on your machine and talks only to your daemon. Whatever the agent reads through it goes to the agent's model, like anything else the agent reads, so treat that data like the rest of your project.

## 1. Create a token for the agent

Open the **Agents** screen and choose **Connect an agent**. Give the agent a name, such as `claude-code`, and pick its access:

| Access | What the agent can do |
| --- | --- |
| Read | Read-only access to status, plans, logs, the ledger, topology, and permissions. |
| Read and operate | Also change the network, deploy DARs, submit commands, and approve plans. Before it approves a step, it is told what the step interrupts or loses, and asked to check with you. |

Choose **Create token**, and the screen shows the token and the setup your client needs. Copy the token now, because it is not shown again and Sandtable keeps only a hash of it.

You can do the same from a terminal:

```bash
sandtable agents add claude-code --access read --root my-net
```

The command prints the token, the command for Claude Code, and the JSON other clients take.

## 2. Add the server to your client

### Claude Code

The Agents screen shows a command like this one, with your paths and token filled in:

```bash
claude mcp add --transport stdio sandtable --env SANDTABLE_AGENT_TOKEN=sta_… -- /usr/local/bin/node --disable-warning=ExperimentalWarning /path/to/sandtable/apps/mcp/src/main.ts --root /path/to/my-net --network my-net
```

Run it in a terminal, in the folder you use Claude Code from. Claude Code keeps the server in your own settings, outside the repository, and you can check it with `claude mcp list`.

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

> **Note** A file that holds a token is a secret, so keep it out of version control.

The setup names the Node that runs your daemon, so a client started from a desktop app finds it even when `node` is not on its path. It also gives the full path of the MCP server that comes with that daemon. That path is `apps/mcp/src/main.ts` in a checkout and `apps/mcp/src/main.js` inside the npm package when you run Sandtable from the installed package. The package also installs the server as the command `sandtable-mcp`, and `sandtable mcp` runs it with the arguments you give it.

## 3. Try it

Ask your agent something like:

- "What is running on my Canton network?" It calls `network_status`.
- "Show the last transactions on bank-a, and who saw each one." It calls `ledger_updates` and `ledger_privacy`.
- "Which parties can act as alice?" It calls `permissions_party_access`.
- "How do I host a party on two validators?" It calls `docs_search`, then `docs_read` for the section it found.

With operate access:

- "Add a validator called bank-c." It calls `change_network` or `network_add`, and gets a plan back.
- "Upload dars/app.dar to bank-a and bank-b." It calls `deploy_dar`.

## Changes and approvals

Every change to the network becomes a plan, as it does in the UI and the CLI. Safe steps start at once, and steps that interrupt nodes or delete data wait for approval.

An agent approves in two calls. The first call to `approve_plan` approves nothing. It lists each step with what it interrupts or loses and returns a short confirmation code. The agent is told to tell you about those steps and to call again with the code only once you agree. Because the code covers the plan, its revision, and the steps, an approval always matches what you were told.

Most MCP clients also ask you before an agent runs a tool that changes things.

## What the agent can use

- **Core tools**: `network_status`, `network_env`, `mint_token`, `list_plans`, `get_plan`, `unit_logs`, `change_network`, `plan_from_spec`, `approve_plan`, `decide_step`, and `cancel_plan`. `network_env` gives the [connection contract](../apps/connect.md) as JSON, a dotenv file, or shell lines. `network_status` and `network_env` take `app` to narrow their answer to one app's validators and its part of the contract, as the CLI's `--app` does, and so does every tool that lists things. `mint_token` gives a Ledger API token for a user on a unit. Because a token carries that user's rights, `mint_token` is offered only to agents with operate access.
- **Documentation tools**: `docs_search` finds the sections of these docs that answer a question, and `docs_read` reads a page or one of its sections, or lists every page. They serve the docs of the Sandtable the server runs from, so they match your version, and they work even when no daemon is running. An agent looks up how to write `sandtable.json` or an app spec here, in [sandtable.json fields](../reference/spec-fields.md) and [App spec fields](../reference/app-spec-fields.md), instead of guessing.
- **One tool per CLI command** of each feature, such as `deploy_dar` for `sandtable deploy dar`, `ledger_updates` for `sandtable updates`, and `network_add` for `sandtable add`.

An agent with read access is offered only the tools that read. The [MCP tools reference](tools.md) lists every tool and its arguments.

Deleting networks stays yours. No tool destroys a network, because that deletes every node's ledger data, and `sandtable list` reads Docker directly rather than the daemon. An agent you ask to free disk space or remove a network suggests `sandtable list`, `sandtable destroy <folder>`, and `sandtable destroy --orphaned` for you to run. See [Removing networks](../cli/guide.md#removing-networks). Stopping a network keeps its data, and an agent with operate access can do that.

When the agent connects, the server also tells it what Sandtable is. It says that the network is declared in `sandtable.json` and its app specs, including a party hosted on several validators. It also explains that every change becomes a plan and how approvals work, and asks the agent to look up a file's format or a workflow with the documentation tools before guessing, and to check a workflow spec it writes with `workflows_check`. Last, it says that the wallet's connections and transactions are yours to approve on the Wallet screen, that deleting a network is yours, with the commands to suggest, and which access the agent's token has. With `--docs-only`, it says that only the documentation tools are there, and how to connect the agent to a network.

## When something goes wrong

The agent reads what went wrong from the tool's answer, and usually tells you.

| The agent says | What to do |
| --- | --- |
| No Sandtable daemon is running | Start the daemon for your project. The server finds it again on the next call. |
| Sandtable did not accept this agent's token | The token was revoked, or mistyped. Connect the agent again and update the token in your client. |
| Sandtable refused (forbidden): … has read access | The agent asked for a change with read access. Connect it again with operate access if you want it to. |
| The server does not start: `SANDTABLE_AGENT_TOKEN is not set` | The client does not pass the token. Check the `env` part of its setup. To read only the documentation, add `--docs-only` instead. |

## How it works

- The MCP server is `apps/mcp`. Your client starts it and talks to it over standard input and output, and it speaks every current version of MCP.
- On every call, the server reads `.sandtable/<network>/daemon.json` to find the daemon, so it finds the daemon again after a restart on another port. It calls the daemon's [HTTP API](../api/guide.md) with the agent's token and never with your session token.
- The daemon checks the token and holds the agent to its access. See [Agent access and tokens](access.md).
