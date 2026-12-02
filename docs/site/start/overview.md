# Overview

Sandtable is a local development environment for Canton Network applications. You describe a network in one file, run it on the real Splice and Canton images, change it while it runs, and see what your application does on it. The name comes from the sand table that planners lay out to play a scenario through before the real thing.

## What it offers

- **A network from one file.** `sandtable.json` names a super validator (SV), your validators, and the parties, users, and DARs to seed them with. You commit it with your code. See [The spec](../concepts/spec.md).
- **Real nodes.** Sandtable runs upstream's Splice and Canton images and compose files, unmodified, and calls their APIs. Nothing is simulated.
- **Changes you approve.** Every change becomes a plan. A step that interrupts nodes or deletes data waits for your approval, and says what it costs before it runs. See [Plans and approvals](../concepts/plans.md).
- **Many validators on a laptop.** By default every Canton node shares one process and every Splice app another. An SV and ten validators measured 6.9 GB of memory. See [The shared layout](../concepts/shared-layout.md).
- **One daemon, three ways in.** A web UI, a command line, and an HTTP API talk to the same daemon, so anything you can do in one you can do in the others.

What you can do with a running network:

| Area | What you get |
| --- | --- |
| [Network](../ui/network.md) | Add, park, bring back, take offline, and remove validators. Logs, endpoints, and tokens for each node |
| [Apps](../apps/open.md) | Open an example: review what it brings, approve it, and use its UIs, each on its own address and connected to its validators |
| [Wallet](../apps/wallet.md) | Point the dApp you test at a local CIP-103 wallet that acts as your seeded parties, and approve each connection and transaction it sends |
| [Topology](../ui/topology.md) | Which participants host each party, which have vetted each package, synchronizer members, and topology transactions |
| [Deploy](../ui/deploy.md) | Upload DARs, allocate parties, create users, and submit commands, with forms built from your DAR's types |
| [Ledger](../ui/ledger.md) | Each validator's updates, a party's view, transaction trees, active contracts with their fields, a contract's lifecycle, the workflow around a transaction, updates as they happen, and who holds what of a transaction |
| [Permissions](../ui/permissions.md) | Users and rights on each validator, grant and revoke, and ask a node what a user may do |
| [Agents](../agents/mcp.md) | Let a coding agent use Sandtable over MCP, with its own token and access you choose |

## How it fits together

- **The daemon** runs on your machine, one per network, and listens on 127.0.0.1 only. It reads `sandtable.json`, makes plans, runs them with Docker Compose, and serves the web UI and the HTTP API.
- **The web UI** is a page the daemon serves. Open the address it prints when it starts.
- **The CLI**, `sandtable`, finds the daemon for your project and calls its API. It never changes a network by itself.
- **Agents** connect through an MCP server that calls the same API. Each agent gets its own token from the Agents screen or `sandtable agents add <name> --access read|operate`, and its MCP client starts `node apps/mcp/src/main.ts --root <project>` with that token in `SANDTABLE_AGENT_TOKEN`. Read access can only read; operate access can change things. Revoking a token disconnects the agent. See [Connect an agent](../agents/mcp.md).

## What it is not

- **Not for real value.** Networks use upstream's published demo credentials and token secret. Never point Sandtable at anything that holds real assets. See [Security](../reference/security.md).
- **Not a simulator.** Every behavior you see comes from a real node.
- **Not for operating production or DevNet nodes.** It runs local networks only.
- **Not a replacement for the Splice wallet, Scan, or SV UIs.**
- **One SV per network, and one running network at a time.** A laptop has memory for one.
- **Not a migration tool.** Moving a network to another stack means making a new network.

## Where to go next

- [Try the demo](demo.md): every screen, on fake nodes, without Docker. It takes a minute.
- [Install](install.md), then [run your first network](first-network.md).
- [What is built](status.md): what works today and what is planned.
