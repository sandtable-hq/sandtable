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
| A2 to A5 | On the Ledger screen: contracts by template with decoded fields, a page per contract, the workflow around a transaction, the newest update after an offset, and a live view across validators. Seed DARs named by URL and checked against their sha256. Watch mode, which rebuilds your Daml with your dpm and uploads the DAR. The CIP-103 wallet for the dApps you test. The npm package. See [Ledger](../ui/ledger.md), [Watch](../ui/deploy.md#watch), and [Test with a wallet](../apps/wallet.md) | Built. The npm package is not published yet |
| A6. App specs | `sandtable start [folder]` and `sandtable check [folder]`, and the hello sample in `samples/hello` as a network spec. See [Your first network](first-network.md) | Built |
| | App specs: an app described in a spec of its own, kept in the app's repository, and a network's `sandtable.json` at `sandtable/v2` composed of the app specs it lists, by path or by URL. Changes from the UI and CLI are written into the file that declares what they change, and the lock records each app spec. See [A network composed of apps](../concepts/spec.md#a-network-composed-of-apps) | Built. The hello sample is one app spec and a validator of its users; the presets are networks with no app. A `sandtable/v1` file is refused, and `sandtable check` prints it as v2 |
| A7. Apps on the network view | Pan and zoom on the network picture. See [Network](../ui/network.md) | Built |
| | Each app drawn as a named outline around its validators, with a panel of its own at `/network/apps/<id>`. See [An app](../ui/network.md#an-app) | Built |
| A8. Every screen by app | The app filter in the sidebar and the address, applied by every screen. Connect grouped by app, and the connection contract's `apps` section. Transactions between apps marked as such on Ledger. See [Filtering by app](../ui/opening.md#filtering-by-app) | Built |
| | `--app` on the CLI's commands that list things, `status`, `env`, `ledger recent`, `users`, `deploy dars`, and the rest, and `app` on the MCP tools made from them. See [the CLI guide](../cli/guide.md#values-for-your-application) | Built |
| M4. Synchronizers | More synchronizers than the global one, drawing links between validators and synchronizers, reassignment | Planned |
| M5. Traffic | Measured, estimated, and projected synchronizer traffic | Planned |
| M6. Packaging | A signed macOS desktop app, and qualification across supported stacks | Planned |

The tool that turns a new Splice release into a stack manifest, `tools/stack-bump`, exists. See [Stacks](../concepts/stacks.md).

Agent access is built too: coding agents use Sandtable through an MCP server, each with its own token and the access you choose. See [Connect an agent (MCP)](../agents/mcp.md).

## Removed

An earlier plan had Sandtable host example apps. That was built and has been removed: the app gateway that served an example's UI on its own address and proxied its ledger calls, the Apps screen with its review and approval of an example and its call log, guides and the guide panel, the `apps` and `guide` fields of `sandtable.json`, `sandtable open` with git and spec URLs, recent examples, `sandtable examples`, `sandtable new`, and the example template. `sandtable start` replaces `sandtable open` for a folder on your machine. You run your app's UI and backend yourself, and connect them from the [Connect screen](../apps/connect.md).

A lock written while apps existed may still list their ports. Sandtable reads it as it is and drops them the next time it writes the lock.

## Planned for later

- **The isolated layout.** One process per component for a unit you want to stop, limit, or crash on its own. The spike proved it works, at about 2.4 GB per validator. The spec accepts only the shared layout for now.
- **More than one SV**, attaching read-only to a remote validator, snapshots, and fault injection.

## Open questions

These are known unknowns, and Sandtable shows them as such rather than guessing:

- **Whether a validator stays offline.** Taking a validator offline disconnects its participant. Whether its validator app connects it again by itself has not been seen on a live network yet. If it does, the Network screen says the validator "should be offline" and offers to take it offline again.
- **How soon a change of rights applies.** A node may keep a user's old rights for a short time. The Permissions screen says so when a proof disagrees with the rights.
- **Whether act-as-any-party includes reading and executing as any party.** The documentation does not say. Sandtable assumes it does and marks such answers "assumed".
