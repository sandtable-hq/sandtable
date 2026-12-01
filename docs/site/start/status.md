# What is built

Sandtable is built in milestones. This page says which are done, so you know what to expect.

> **Note** Every part described in these docs is built and tested on fakes and on recorded node output. The qualification suites that run it against a live network are written and have not been run yet. Expect rough edges on a real network, and report what you find.

## Milestones

| Milestone | What it covers | State |
| --- | --- | --- |
| M1. Lifecycle | The spec, the lock, state, plans and approvals, the operation engine, the sv and validator units, the shared layout with validation and rollback, pre-flight checks | Built |
| M2. Deploy and inspect | Seeding parties, users, and DARs. DAR upload, command submission, update lists, a party's view, transaction trees, active contracts, party hosting and package vetting, `sandtable env` | Built |
| M3. Understand | The privacy view, rights management, topology from the Admin API, forms from DAR types, taking a validator offline | Built |
| | Seed scripts and the script runner | Planned |
| A. Apps and examples | Open an app or an example from its own repository or one config file, with its UI connected to the validators and a guide through every step. Connecting your own app's backend and UI by configuration. Watch mode that rebuilds and uploads your DAR. Wallet UIs and Canton Coin for apps that charge | Planned, next |
| M4. Synchronizers | More synchronizers than the global one, drawing links between validators and synchronizers, reassignment | Planned |
| M5. Traffic | Measured, estimated, and projected synchronizer traffic | Planned |
| M6. Packaging | A signed macOS desktop app, and qualification across supported stacks | Planned |

The tool that turns a new Splice release into a stack manifest, `tools/stack-bump`, exists. See [Stacks](../concepts/stacks.md).

Agent access is built too: coding agents use Sandtable through an MCP server, each with its own token and the access you choose. See [Connect an agent (MCP)](../agents/mcp.md).

## Planned for later

- **The isolated layout.** One process per component for a unit you want to stop, limit, or crash on its own. The spike proved it works, at about 2.4 GB per validator. The spec accepts only the shared layout for now.
- **More than one SV**, attaching read-only to a remote validator, snapshots, and fault injection.

## Open questions

These are known unknowns, and Sandtable shows them as such rather than guessing:

- **Whether a validator stays offline.** Taking a validator offline disconnects its participant. Whether its validator app connects it again by itself has not been seen on a live network yet. If it does, the Network screen says the validator "should be offline" and offers to take it offline again.
- **How soon a change of rights applies.** A node may keep a user's old rights for a short time. The Permissions screen says so when a proof disagrees with the rights.
- **Whether act-as-any-party includes reading and executing as any party.** The documentation does not say. Sandtable assumes it does and marks such answers "assumed".
