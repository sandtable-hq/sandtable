# Overview

Sandtable is a local development environment for Canton Network applications. You describe a network in one file and start it with one command on the real Splice and Canton images. Then you connect your own app to it, change the network while it runs, and see what your app does on it. The name comes from the sand table that planners lay out to play a scenario through before the real thing.

## How you use it

1. **Write or copy a `sandtable.json`.** It names a super validator (SV), your validators, and the parties, users, and DARs to seed them with. Copy a preset from `presets/`, or the whole folder of the hello sample, `samples/hello`, and commit the file with your code. See [The spec](../concepts/spec.md).
2. **Run `sandtable start <folder>`.** It checks the spec, starts Sandtable for the folder, prints the address of its web UI, and brings the network up once you approve the plan. See [Your first network](first-network.md).
3. **Connect your app from the Connect screen.** Your app's UI, backend, and scripts run on your machine, in whatever way you already run them. Sandtable gives them each validator's endpoints, the party ids, the users, and tokens, as JSON, as environment variables, or in a config file of your own. See [Connect your app](../apps/connect.md).

## What it offers

- **A network from one file.** `sandtable.json` says what exists in the network, and you commit it with your code. See [The spec](../concepts/spec.md).
- **Real nodes.** Sandtable runs upstream's Splice and Canton images and compose files without modifying them, and it calls their APIs, so nothing in the network is simulated.
- **Changes you approve.** Every change becomes a plan. A step that interrupts nodes or deletes data says what it costs and waits for your approval before it runs. See [Plans and approvals](../concepts/plans.md).
- **Many validators on a laptop.** By default every Canton node shares one process and every Splice app shares another. A network of an SV and ten validators used 6.9 GB of memory when measured. See [The shared layout](../concepts/shared-layout.md).
- **One daemon, three ways in.** A web UI, a command line, and an HTTP API talk to the same daemon, so anything you can do in one you can do in the others.

What you can do with a running network:

| Area | What you get |
| --- | --- |
| [Network](../ui/network.md) | Add, park, bring back, take offline, and remove validators. Logs, endpoints, and tokens for each node |
| [Connect](../apps/connect.md) | What your app needs to reach each validator: endpoints, party ids, users, tokens, snippets, and the network's `.env` and `env.json` |
| [Wallet](../apps/wallet.md) | Point the dApp you test at a local CIP-103 wallet that acts as your seeded parties, and approve each connection and transaction it sends |
| [Topology](../ui/topology.md) | Which participants host each party, which have vetted each package, synchronizer members, and topology transactions |
| [Deploy](../ui/deploy.md) | Upload DARs, allocate parties, create users, and submit commands, with forms built from your DAR's types |
| [Ledger](../ui/ledger.md) | Each validator's updates, a party's view, transaction trees, active contracts with their fields, a contract's lifecycle, the lineage of a transaction, updates as they happen, and who holds what of a transaction |
| [Workflows](../ui/workflows.md) | Each app's workflows from its [workflow specs](../apps/workflows.md), drawn as boards: who acts in each step, who is expected to see it, and what comes in disclosed, with links to the transactions matched to each step |
| [Traffic](../ui/traffic.md) | What the synchronizer charges: each transaction's cost envelope by envelope, every member's traffic over time, and the cost at MainNet's prices |
| [Permissions](../ui/permissions.md) | Users and rights on each validator, grant and revoke, and ask a node what a user may do |
| [Agents](../agents/mcp.md) | Let a coding agent use Sandtable over MCP, with its own token and access you choose |

## How it fits together

- **The daemon** runs on your machine, one per network, and listens on 127.0.0.1 only. It reads `sandtable.json`, makes plans, runs them with Docker Compose, and serves the web UI and the HTTP API. `sandtable start` runs it for you in the foreground.
- **The web UI** is a page the daemon serves. Open the address `sandtable start` prints.
- **The CLI**, `sandtable`, finds the daemon for your project and calls its API. `sandtable start` starts a daemon first. The CLI never changes a network by itself, because every change goes through the daemon's plans.
- **Agents** connect through an MCP server that calls the same API. Each agent gets its own token from the Agents screen or `sandtable agents add <name> --access read|operate`, and its MCP client starts Sandtable's MCP server for the project with that token in `SANDTABLE_AGENT_TOKEN`. The Agents screen gives the exact command. Read access can only read, and operate access can change things. Revoking a token disconnects the agent. See [Connect an agent](../agents/mcp.md).

## What it is not

- **Not for real value.** Networks use upstream's published demo credentials and token secret, so never point Sandtable at anything that holds real assets. See [Security](../reference/security.md).
- **Not a simulator.** Every behavior you see comes from a real node.
- **Not a host for your app.** Sandtable serves no app's UI and runs no app's backend, so you run them yourself and connect them to the network.
- **Not for operating production or DevNet nodes.** It runs local networks only.
- **Not a replacement for the Splice wallet, Scan, or SV UIs.**
- **One SV per network, and one running network at a time.** A laptop has enough memory for one.
- **Not a migration tool.** Moving a network to another stack means making a new network.

## Where to go next

- [Install](install.md), then [run your first network](first-network.md): three apps, a token registry and two wallets, a token moving between them, and the registry's own app connected through Sandtable's wallet.
- [Limitations](../reference/limitations.md): what Sandtable does not do, before you rely on it.
