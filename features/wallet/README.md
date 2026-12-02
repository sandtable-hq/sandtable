# features/wallet

An optional CIP-103 wallet for the dApps a person tests on the local network: a remote wallet under the Canton dApp Standard, on its own loopback port, that acts as the parties the spec seeds and runs nothing until the person approves it on the Wallet screen. The user documentation is `docs/site/apps/wallet.md`.

## What it offers

- **The endpoint** (`server/endpoint.ts`), on `127.0.0.1` at a port kept in `.sandtable/<network>/wallet.json` (`server/port.ts`, `server/serve.ts`): JSON-RPC 2.0 on `POST /api/v0/dapp`, the session's events as Server-Sent Events on `GET /api/v0/dapp/events`, the approval page at `/approve` (the CIP-103 `userUrl`), and a page at `/`.
- **The Wallet screen** (`/wallet`, after Connect), in tabs with their counts, the URL in the header on every one: Waiting for you (`/wallet`), with Approve and Reject; Connect a dApp (`/wallet/connect`), the URL, a dApp SDK snippet, and the steps; dApps (`/wallet/dapps`), their primary account, the auto-approve switch, and Disconnect; Transactions (`/wallet/transactions`), with links to their updates; and Accounts (`/wallet/accounts`), by app. A banner on the other tabs says when requests wait.
- **CLI:** `sandtable wallet`, from `cliCommands`. Approving has no command.
- **Routes** under `/api/wallet`: `GET /api/wallet` for any caller that may read; approving, rejecting, a dApp's settings, and disconnecting a dApp for the person's session only. **Topic** `wallet/status`.

## How the dApp SDK reaches it

Read from canton-network/wallet at commit 69b01e5 (source files named in each module's header):

| The SDK | The wallet |
| --- | --- |
| `RemoteAdapter({ name, rpcUrl })` POSTs JSON-RPC with `Authorization: Bearer <session token>` once it has one (`HttpTransport`) | `rpc.ts` dispatches the async dApp API's methods; `wallet.ts` answers them |
| `connect` opens `userUrl` in its popup and waits for a connected `statusChanged` (`sdk-controller.ts`) | `connect` queues a request and answers `{ isConnected: false, userUrl }`. Once approved, the page at `userUrl` posts `{ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token, sessionId }` to the dApp's window (`pages.ts`); the SDK then opens the event stream and asks `status` |
| The popup handshake, `SPLICE_WALLET_BROADCAST_ORIGIN` until `SPLICE_WALLET_BROADCAST_ORIGIN_ACK` (`popup.ts`) | The approval page answers it |
| `EventSource(rpcUrl + "/events?token=…")`, each event's data a JSON array of arguments (`DappAsyncProvider.ts`, the upstream Wallet Gateway's `sse-sink.ts`) | `endpoint.ts` streams the session's events; events sent before a stream opens wait in the session |
| `prepareExecuteAndWait` = `prepareExecute` + waiting for `txChanged` executed or failed with the command id | `prepareExecute` queues the transaction and emits `pending`; approving submits it with `POST /v2/commands/submit-and-wait` and emits `executed` with `{ updateId, completionOffset }`, or `failed` with a CIP-103 code |

## Rules it keeps

- Nothing runs without the person: connecting and every transaction wait, decided through session routes. A per-origin switch runs transactions without asking until Sandtable stops, off by default.
- A dApp never holds a ledger token. Its session token is the wallet's own, `stw_` and 32 random bytes, kept as a sha256 in memory and bound to the origin that connected. It is never logged and never in the status. The SDK sends it as the event stream's `token` query parameter, which a browser's EventSource needs; Sandtable logs no URL.
- Browsers are let in from loopback origins only (`127.0.0.1`, `localhost`, `[::1]`, or a name under `.localhost`, over http or https, `isLoopbackOrigin`), with CORS for that origin; the Host header must name the listener; the approval page's call is for the wallet's own origin only.
- `ledgerApi` reads only: any GET under `/v2/`, and the POST operations in `READ_POSTS` (`server/ledger.ts`).
- Commands and `ledgerApi` requests are the JSON Ledger API's own format by CIP-103's definition, so the wallet passes them to the node as they are, rather than through `packages/canton-client`'s domain model, which has no disclosed contracts, create-and-exercise, or exercise-by-key.
- Everything but the port lives in memory and ends when Sandtable stops.

## Files

| File | Holds |
| --- | --- |
| `shared/protocol.ts` | The endpoint's paths, the provider id, the dApp API version, the network id |
| `shared/types.ts`, `shared/routes.ts`, `shared/cli.ts` | What the screen and CLI read, the routes and topic, the CLI command |
| `server/wallet.ts` | `WalletService`: accounts, sessions, the approval queue, transactions, events, the approval page's tickets |
| `server/rpc.ts`, `server/cip103.ts`, `server/errors.ts` | JSON-RPC 2.0, the dApp API's request and answer shapes, CIP-103's error codes |
| `server/ledger.ts` | Submitting and reading through the JSON Ledger API, and what `ledgerApi` may read |
| `server/endpoint.ts`, `server/pages.ts` | The listener, and the approval page with its script |
| `server/port.ts`, `server/serve.ts` | `wallet.json`, and keeping the listener up |
| `server/testing/world.ts` | A network for the tests, without Docker |
| `web/` | The Wallet screen; `web/view.ts` holds what it says, tested without a browser |

The qualification suite is `e2e/wallet/wallet.qual.ts`.
