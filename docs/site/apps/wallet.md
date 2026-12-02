# Test with a wallet

Sandtable includes a small wallet for the dApps you test on your local network. It speaks CIP-103, the Canton dApp Standard, as a remote wallet, so a dApp built on the dApp SDK, or on any CIP-103 client, connects to it as it would to a real wallet: it lists accounts, sends transactions for approval, and reads the ledger. Using it is optional, and it is local only: it listens on your machine's loopback address, acts as the parties your spec seeds, and runs nothing until you approve it on the **Wallet** screen.

<!-- Built with the wallet feature (features/wallet). Checked against the dApp SDK's remote adapter by reading its source at canton-network/wallet 69b01e5; not yet run in a browser against a live network (e2e/wallet/wallet.qual.ts drives the endpoint over HTTP). -->

## What it is

| | |
| --- | --- |
| **Endpoint** | `http://127.0.0.1:<port>/api/v0/dapp`, JSON-RPC 2.0 over HTTP POST, with its events at `/api/v0/dapp/events` as Server-Sent Events. The **Wallet** screen and `sandtable wallet` show the URL |
| **Port** | Picked once, when Sandtable first runs for the network, and kept in `.sandtable/<network>/wallet.json`, readable by you only, so the URL stays the same when Sandtable restarts |
| **Accounts** | Each user in `seed.users` that has a `primaryParty` is one account: that party, with its alias as the account's hint. A party the network has not allocated yet is not offered |
| **Who acts** | A transaction runs as the account's user on its validator, with a Ledger API token Sandtable keeps to itself. The dApp never holds a ledger token |
| **Network id** | `canton:sandtable-<network>`, the CAIP-2 id `getActiveNetwork` answers |

For example, the hello example's seed gives `issuer-app` and `alice-app` primary parties on bank-a, and `bob-app` one on bank-b, so the wallet has three accounts: issuer, alice, and bob.

```json
"users": [
  { "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }
]
```

## Point your dApp at it

Open the **Wallet** screen and copy the endpoint URL. With the dApp SDK, add Sandtable as a remote wallet when your app loads; the screen has this snippet with your URL filled in:

```ts
import * as sdk from "@canton-network/dapp-sdk";
import { RemoteAdapter } from "@canton-network/dapp-sdk";

// Once, when the app loads: Sandtable's wallet joins the wallet picker.
await sdk.init({
  additionalAdapters: [new RemoteAdapter({ name: "Sandtable", rpcUrl: "http://127.0.0.1:52011/api/v0/dapp" })],
});

// On a "Connect wallet" click. Approve the connection on Sandtable's Wallet screen.
await sdk.connect();
const account = await sdk.getPrimaryAccount();
```

From then on your dApp calls the SDK as it would with any wallet: `sdk.listAccounts()`, `sdk.prepareExecute({ commands })`, `sdk.ledgerApi({ requestMethod: "get", resource: "/v2/state/ledger-end" })`, and the `onTxChanged` and `onAccountsChanged` events.

### Without the SDK: wallet.js

An example's UI can use the wallet with no dependency and no build step. The template has `ui/wallet.js`, one ES module that speaks the same dApp API the way the SDK's remote adapter does. Call `connectWallet` from a click handler, because it opens the wallet's window first:

```js
import { connectWallet } from "./wallet.js";

connect.onclick = async () => {
  const wallet = await connectWallet("http://127.0.0.1:52011/api/v0/dapp"); // the Wallet screen's URL
  const account = await wallet.primaryAccount();
  const tx = await wallet.submit({ commands: [{ CreateCommand: { templateId, createArguments } }] });
  const { updateId } = await tx.outcome; // once you approve it on the Wallet screen
};
```

`wallet.ledger("GET", "/v2/state/ledger-end")` reads the ledger as the account, and `onTransaction` and `onAccountsChanged` follow the wallet's events. Errors are `WalletError`s with the dApp API's code, such as 4001 when you reject a request.

### Try it with the hello example

The hello example's page has a **Wallet** card, below the parties:

1. Open the hello example (`sandtable open hello`), and open its app's address.
2. Copy the URL from Sandtable's Wallet screen into the card, and click **Connect**. A small window opens; allow pop-ups for the page if the browser blocks it.
3. On the Wallet screen, pick the party the page acts as, such as alice on bank-a, and approve.
4. Click **Issue a token to alice through the wallet**, and approve the transaction on the Wallet screen. The card shows its update id, and the contracts on the page show the new token after the refresh it does.

### Where a dApp may connect from

The wallet lets in pages served from your machine's loopback addresses only: an app Sandtable serves through its [app gateway](open.md#the-app-gateway), and your own dev server on `localhost` or `127.0.0.1`. A page from anywhere else is refused. A client that is not a browser, such as a script, sends no origin and is let in; it still needs your approval to connect.

## What you approve, and where

Every decision is yours, on the **Wallet** screen, in the tab where Sandtable is open. The routes that approve are for your own session only, so a coding agent can never approve a connection or a transaction, and the CLI has no command for it.

1. **Connecting.** When your dApp connects, the SDK opens a small window of the wallet's that says the connection waits for you. The **Wallet** screen shows it under **Waiting for you**, with the page's origin. Pick the **primary account**, the party the dApp acts and reads as by default, and choose **Approve** or **Reject**. Once you approve, the small window hands the connection to your dApp and closes itself.
2. **Each transaction.** `prepareExecute` waits under **Waiting for you** with what it would do: the account it runs as (its user and validator), the parties it acts as, and each command, such as `Create #hello:Hello:Token` or `Exercise Offer on #hello:Hello:Token`. Approving submits it to that validator; a committed transaction cannot be undone. Rejecting runs nothing. The dApp hears the outcome either way.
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

**Recent transactions** on the **Wallet** screen lists the last 100 with their outcome. An executed one links to its update on the [Ledger screen](../ui/ledger.md), and a failed one shows the node's error.

### Approving without asking

Each connected dApp has a switch, **Approve its transactions without asking until Sandtable stops**, off by default. Turned on, every transaction from that dApp's origin runs as soon as it arrives: useful when you click through your dApp again and again. It still shows under **Recent transactions**, marked auto-approved. Turn it off, or restart Sandtable, to be asked again. Connecting always asks.

### Connected dApps

**Connected dApps** lists each connection with its origin and its primary account, which you can change there: the dApp hears `accountsChanged` with the new primary. **Disconnect** ends a connection; its waiting transactions end with `4900`. Connections live in memory only, so they all end when Sandtable stops, and your dApp connects again, with your approval, after a restart.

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
