# What is built

Sandtable is built in milestones. This page says which are done, so you know what to expect.

> **Note** Every part described in these docs is built and tested on fakes and on recorded node output. The phase A0 experiments ran against a live network on 2 December 2026; the qualification suites that check everything else are written and have not run yet. `npm run a0` runs them all in one command (see [Checking against live nodes](../contributing/live-checks.md)). Expect rough edges on a real network, and report what you find.

## Milestones

| Milestone | What it covers | State |
| --- | --- | --- |
| M1. Lifecycle | The spec, the lock, state, plans and approvals, the operation engine, the sv and validator units, the shared layout with validation and rollback, pre-flight checks | Built |
| M2. Deploy and inspect | Seeding parties, users, and DARs. DAR upload, command submission, update lists, a party's view, transaction trees, active contracts, party hosting and package vetting, `sandtable env` | Built |
| M3. Understand | The privacy view, rights management, topology from the Admin API, forms from DAR types, taking a validator offline | Built |
| | Seed scripts and the script runner | Planned |
| A1. Connect | Connecting your own app's backend and UI by configuration: `sandtable env` as a versioned contract in JSON, dotenv, shell, or any template, `env.json`, `sandtable token`, and the Connect screen. See [Connect your app](../apps/connect.md) | Built |
| A2. Apps | Apps declared in the spec, each UI served on its own address by the app gateway with its ledger calls proxied for the users it declares, the review and approval of an example, `sandtable open <folder>`, `sandtable check`, and the Apps screen. The example template and the hello example in `examples/`, with `sandtable.js`, the client module example UIs use. See [Open an example](../apps/open.md) and [Write an example](../apps/write.md) | Built |
| A3. Understand | The guide panel beside every screen, with links into Sandtable and what changed since each step started, and the call log on the Apps screen. On the Ledger screen: the latest transaction since a step, contracts by template with decoded fields, a page per contract, the workflow around a transaction, and a live view across validators. See [Follow a guide](../apps/guide.md) and [Ledger](../ui/ledger.md) | Built |
| A4. Open from anywhere | `sandtable open` of a git URL, cloned with your git into your Sandtable home, or of a spec URL whose DARs, UI archives, and guide are named by URL and checked against their sha256; recent examples; the Examples view of the Apps screen; and watch mode, which rebuilds your Daml with your dpm and uploads the DAR when its sources change. See [Open an example](../apps/open.md) and [Write an example](../apps/write.md) | Built |
| A5. Services and payments | The npm package, so `sandtable` runs without a checkout: the CLI, the daemon, and the MCP server compiled to JavaScript with the web UI, the stacks, the presets, the template, and the hello example, with `sandtable open hello` and `sandtable new`. See [Install](install.md) | Built, not published yet |
| | An example's own services from its Compose file, wallet UIs and Canton Coin for apps that charge, and the licensing app as an advanced example | Planned, next |
| M4. Synchronizers | More synchronizers than the global one, drawing links between validators and synchronizers, reassignment | Planned |
| M5. Traffic | Measured, estimated, and projected synchronizer traffic | Planned |
| M6. Packaging | A signed macOS desktop app, and qualification across supported stacks | Planned |

The tool that turns a new Splice release into a stack manifest, `tools/stack-bump`, exists. See [Stacks](../concepts/stacks.md).

A wallet for the dApps you test is built too: an optional CIP-103 remote wallet on a loopback port that acts as the parties your spec seeds, with each connection and transaction approved on the Wallet screen. See [Test with a wallet](../apps/wallet.md).

Agent access is built too: coding agents use Sandtable through an MCP server, each with its own token and the access you choose. See [Connect an agent (MCP)](../agents/mcp.md).

## Planned for later

- **The isolated layout.** One process per component for a unit you want to stop, limit, or crash on its own. The spike proved it works, at about 2.4 GB per validator. The spec accepts only the shared layout for now.
- **More than one SV**, attaching read-only to a remote validator, snapshots, and fault injection.

## Open questions

These are known unknowns, and Sandtable shows them as such rather than guessing:

- **Whether a validator stays offline.** Taking a validator offline disconnects its participant. Whether its validator app connects it again by itself has not been seen on a live network yet. If it does, the Network screen says the validator "should be offline" and offers to take it offline again.
- **How soon a change of rights applies.** A node may keep a user's old rights for a short time. The Permissions screen says so when a proof disagrees with the rights.
- **Whether act-as-any-party includes reading and executing as any party.** The documentation does not say. Sandtable assumes it does and marks such answers "assumed".
