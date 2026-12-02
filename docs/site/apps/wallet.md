# Test with a wallet

Sandtable includes a small wallet for the dApps you test on your local network. It speaks CIP-103, the Canton dApp Standard, as a remote wallet, so a dApp built on the dApp SDK, or on any CIP-103 client, connects to it as it would to a real wallet: it lists accounts, sends transactions for approval, and reads the ledger. Using it is optional, and it is local only: it listens on your machine's loopback address, acts as the parties your spec seeds, and runs nothing until you approve it on the **Wallet** screen.

<!-- Built with the wallet feature (features/wallet). Checked against the dApp SDK's remote adapter by reading its source at canton-network/wallet 69b01e5. In a browser, 2026-12-02, with @canton-network/dapp-sdk 1.10.0 in a Vite app against a live network: the SDK loads only with @walletconnect/sign-client installed or aliased, it does not export getPrimaryAccount, and connect() reaches the wallet and opens its window. Approving from that window is not yet run in a browser (e2e/wallet/wallet.qual.ts drives the endpoint over HTTP). -->

## What it is

| | |
| --- | --- |
| **Endpoint** | `http://127.0.0.1:<port>/api/v0/dapp`, JSON-RPC 2.0 over HTTP POST, with its events at `/api/v0/dapp/events` as Server-Sent Events. The **Wallet** screen and `sandtable wallet` show the URL |
| **Port** | Picked once, when Sandtable first runs for the network, and kept in `.sandtable/<network>/wallet.json`, readable by you only, so the URL stays the same when Sandtable restarts |
| **Accounts** | Each user in `seed.users` that has a `primaryParty` is one account: that party, with its alias as the account's hint. A party the network has not allocated yet is not offered |
| **Who acts** | A transaction runs as the account's user on its validator, with a Ledger API token Sandtable keeps to itself. The dApp never holds a ledger token |
| **Network id** | `canton:sandtable-<network>`, the CAIP-2 id `getActiveNetwork` answers |

For example, the seed of the hello sample, `samples/hello`, gives `issuer-app` and `alice-app` primary parties on bank-a, and `bob-app` one on bank-b, so the wallet has three accounts: issuer, alice, and bob.

```json
"users": [
  { "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }
]
```

## Point your dApp at it

Open the **Wallet** screen's **Connect a dApp** tab and copy the URL. With the dApp SDK, add Sandtable as a remote wallet when your app loads; the tab has this snippet with your URL filled in:

```ts
import * as sdk from "@canton-network/dapp-sdk";
import { RemoteAdapter } from "@canton-network/dapp-sdk";

// Once, when the app loads: Sandtable's wallet joins the wallet picker.
await sdk.init({
  additionalAdapters: [new RemoteAdapter({ name: "Sandtable", rpcUrl: "http://127.0.0.1:52011/api/v0/dapp" })],
});

// On a "Connect wallet" click: the SDK opens the wallet's window, which browsers allow only from a
// click. Approve the connection on Sandtable's Wallet screen.
await sdk.connect();
const primary = (await sdk.listAccounts()).find((account) => account.primary);
```

From then on your dApp calls the SDK as it would with any wallet: `sdk.listAccounts()`, `sdk.prepareExecute({ commands })`, `sdk.ledgerApi({ requestMethod: "get", resource: "/v2/state/ledger-end" })`, and the `onTxChanged` and `onAccountsChanged` events.

Two things to know about the dApp SDK, as of version 1.10.0:

- **Connect from a click.** `connect()` opens a small window of the wallet's, and browsers block a window that a page opens other than right after a click. Call it from your **Connect wallet** button's handler, and load the SDK before the click rather than in it.
- **WalletConnect.** The SDK imports `@walletconnect/sign-client` when it loads, although it declares it an optional peer dependency. Unless you install it, loading the SDK fails; with Vite, the error is `Could not resolve "@walletconnect/sign-client" imported by "@canton-network/dapp-sdk"`. If your dApp connects to remote wallets only, such as Sandtable's, point the import at a stub instead. With Vite:

```ts
// vite.config.ts
resolve: { alias: { "@walletconnect/sign-client": fileURLToPath(new URL("src/walletconnect-stub.ts", import.meta.url)) } },
```

```ts
// src/walletconnect-stub.ts: what the SDK imports in place of WalletConnect's client.
export default class SignClient {
  static init(): never {
    throw new Error("This dApp connects to remote wallets only");
  }
}
```

### Where a dApp may connect from

The wallet lets in pages served from your machine's loopback addresses only: your own dev server, or any other server of yours, at `localhost`, `127.0.0.1`, `[::1]`, or a name under `.localhost`, over http or https, on any port. A page from anywhere else is refused. A client that is not a browser, such as a script, sends no origin and is let in; it still needs your approval to connect.

## The Wallet screen

The **Wallet** screen has a tab for each thing you do with the wallet. The wallet's URL, with a copy button, is above the tabs on every one.

| Tab | Address | What it is for |
| --- | --- | --- |
| **Waiting for you** | `/wallet` | The connections and transactions that wait for you to approve or reject them. With no dApp connected yet, it offers **Connect a dApp** |
| **Connect a dApp** | `/wallet/connect` | Three steps: copy the URL, add it to your dApp with the snippet, and approve the connection |
| **dApps** | `/wallet/dapps` | The connected dApps, their primary account, and auto-approve |
| **Transactions** | `/wallet/transactions` | What the dApps sent, with each outcome |
| **Accounts** | `/wallet/accounts` | The accounts, by app |

Each tab shows how many it holds. When a request waits and you are on another tab, a banner says so, with **Review**.

## What you approve, and where

Every decision is yours, on the **Wallet** screen, in the tab where Sandtable is open. The routes that approve are for your own session only, so a coding agent can never approve a connection or a transaction, and the CLI has no command for it.

1. **Connecting.** When your dApp connects, the SDK opens a small window of the wallet's that says the connection waits for you. The **Wallet** screen shows it under **Waiting for you**, with the page's origin. Pick the **primary account**, the party the dApp acts and reads as by default, and choose **Approve** or **Reject**. Once you approve, the small window hands the connection to your dApp and closes itself.
2. **Each transaction.** `prepareExecute` waits under **Waiting for you** with what it would do: the account it runs as (its user and validator), the parties it acts as, and each command, such as `Create #sandtable-hello:Hello:Token` or `Exercise Offer on #sandtable-hello:Hello:Token`. Approving submits it to that validator; a committed transaction cannot be undone. Rejecting runs nothing. The dApp hears the outcome either way.
3. **Nothing decided in 5 minutes expires**, and does not run. The dApp SDK stops waiting after 5 minutes too.

What the dApp hears about a transaction, as `txChanged`:

| Status | When |
| --- | --- |
| `pending` | At once, when it arrives |
| `executed` | The node committed it. The payload has its `updateId` and `completionOffset` |
| `failed` with code `4001` | You rejected it |
| `failed` with code `-32003` | The node refused it. The message is the node's error, such as `DAML_INTERPRETATION_ERROR: …`, and `data.code` its code |
| `failed` with code `-32002` | Nobody approved it in time, or the validator could not be reached |
| `failed` with code `4900` | The dApp's connection ended before you decided |

**Transactions** on the **Wallet** screen lists the last 100 with their outcome. An executed one links to its update on the [Ledger screen](../ui/ledger.md), and a failed one shows the node's error.

### Approving without asking

Each connected dApp has a switch, **Approve its transactions without asking until Sandtable stops**, off by default. Turned on, every transaction from that dApp's origin runs as soon as it arrives: useful when you click through your dApp again and again. It still shows under **Transactions**, marked auto-approved. Turn it off, or restart Sandtable, to be asked again. Connecting always asks.

### dApps

**dApps** lists each connection with its origin and its primary account, which you can change there: the dApp hears `accountsChanged` with the new primary. **Disconnect** ends a connection; its waiting transactions end with `4900`. Connections live in memory only, so they all end when Sandtable stops, and your dApp connects again, with your approval, after a restart.

## Accounts by app

When the network is composed of apps, **Accounts** has an **App** column and lists each app's accounts together, in the order the network spec lists the apps, then the accounts of no app. An account belongs to the app whose spec declares its user, or whose validator its user is on. With the [app filter](../ui/opening.md#filtering-by-app) on, **Accounts** and **Transactions** keep the selected apps' accounts, and the transactions that act as one of their parties. What waits for your approval, and the connected dApps, are always shown, so a filter never hides a request.

## What it cannot do

- **Sign messages.** Every account is a party hosted on one of your local validators, which signs for it: there is no key of the party's own to sign a message with. `signMessage` answers `4200` and says so.
- **External parties.** It holds no keys, so it cannot hold or act as a party whose key lives outside the participant.
- **Write through `ledgerApi`.** `ledgerApi` passes on JSON Ledger API reads as the primary account: any `GET`, and the `POST` operations that only read, such as `/v2/state/active-contracts`, `/v2/updates`, and `/v2/updates/update-by-id`. Anything that changes the ledger or a node, such as `/v2/commands/submit-and-wait` or allocating a party, is refused with `4100`: send commands with `prepareExecute`, which you approve. Headers the dApp sends with a `ledgerApi` request are not passed on, and WebSocket streams are not proxied, as CIP-103 leaves them out.
- **Hand out a ledger address or token.** `getActiveNetwork` and `status` give the network id only, so a dApp reads through `ledgerApi`.
- **Reach real networks.** It works only with the network Sandtable runs.

## Reference

The dApp API methods the endpoint answers, per CIP-103's asynchronous dApp API:

| Method | Needs a connection | Answers |
| --- | --- | --- |
| `connect` | No | `{ isConnected: false, userUrl }` while it waits for you; `isConnected: true` when the dApp is connected already |
| `isConnected`, `status` | No | Whether the dApp is connected, whether a validator that hosts an account runs, and for `status` the provider (`sandtable`, remote) and the session |
| `disconnect` | No | `null`, and ends the connection |
| `getActiveNetwork` | Yes | `{ networkId }` |
| `listAccounts`, `getPrimaryAccount` | Yes | The accounts, the primary one marked |
| `prepareExecute` | Yes | `{ userUrl }`, then `txChanged` events |
| `ledgerApi` | Yes | The node's answer to a read |
| `signMessage` | No | Error `4200` |

Errors use CIP-103's codes: `4100` when the dApp is not connected, or acts as a party that is not an account; `-32602` for parameters the method does not take; `-32601` for a method that does not exist, or an event name called as a method; `-32700` and `-32600` for a body that is not a JSON-RPC request; `-32005` when 20 requests of a kind already wait.

The **Wallet** screen reads `GET /api/wallet`, and `sandtable wallet` prints the same: the endpoint, the accounts, the connected dApps, what waits, and the recent transactions. It never holds a token. See [Routes and events](../api/routes.md) and the [command reference](../cli/reference.md).

```sh
sandtable wallet
```
