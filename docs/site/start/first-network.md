# Your first network

You will run a Canton network of three apps on your machine, send a token between people in different wallets, use the token registry's own app through Sandtable's wallet, and see in Sandtable which apps and validators each transfer touches.

| App | Its validator | Who is on it |
| --- | --- | --- |
| **Token registry** | `registry` | `registry-admin`, who issues the token |
| **Wallet A** | `wallet-a` | `alice` and `bob` |
| **Wallet B** | `wallet-b` | `carol` and `dave` |

The token is OpenZeppelin's implementation of the Canton Token Standard (CIP-112). The network runs on the real Splice and Canton images.

## Before you start

- Sandtable, as [Install](install.md) sets it up, and Docker running with about 5 GB of memory.
- Node 22.18 or newer.
- [dpm](https://docs.canton.network/sdks-tools/cli-tools/dpm) and Java 21, to build the token. OpenZeppelin has not published it ready-built yet.

## 1. Get the example

```sh
git clone https://github.com/<owner>/token-example.git
cd token-example
```

## 2. Build the token

```sh
git clone https://github.com/OpenZeppelin/canton-contracts.git ../canton-contracts
(cd ../canton-contracts && dpm install)
node scripts/build-dar.ts ../canton-contracts
```

This builds the token from OpenZeppelin's source and puts it in `dars/`, where the example's specs expect it.

## 3. Start the network

```sh
sandtable start .
```

Sandtable checks the example's files, prints the address of its web UI, and shows what it will create: an SV, the three validators, the five parties and their users, and the token on every validator. Answer `y`.

The first time takes a while: Docker downloads the images, several gigabytes, and the SV takes about two minutes before the validators join. Open the address it printed to watch the network come up. Leave `start` running, and use another terminal from here on.

## 4. Issue the token

```sh
sandtable env --template scripts/config.json.tmpl --out scripts/config.json
node scripts/setup.ts
```

```text
Created the registry's rules contract 00d76e6e6788966b… as registry-admin
Offered 1000 DEMO to alice (wallet-a)
alice accepted 1000 DEMO
…
```

The first command gives the example's scripts what they need to reach the network: each validator's address, the party ids, and a ledger access token for each user. Your own app connects the same way. The second launches the registry and gives each of the four people 1000 DEMO.

## 5. Send some tokens

```sh
node scripts/transfer.ts alice bob 10      # inside Wallet A
node scripts/transfer.ts alice carol 25    # from Wallet A to Wallet B
node scripts/balances.ts
```

```text
account  wallet    available  locked  waiting for it
alice    wallet-a  965.00     0.00    -
bob      wallet-a  1010.00    0.00    -
carol    wallet-b  1025.00    0.00    -
dave     wallet-b  1000.00    0.00    -
```

## 6. Use the registry's app

<!-- 2026-12-02, on the tokens network: every action of the registry's app passed through its backend (mint offer, accept, send across wallets, burn and its confirmation, reject, withdraw). Through Sandtable's wallet, the app reaches the wallet and opens its window; approving the connection, switching the primary account, and approving a transaction are not yet run in a browser. -->

The token registry has a web app of its own, as a real one would: a backend, and a UI that talks to the validators through a wallet. Build the UI once, and start the backend:

```sh
npm install
npm run ui:build
npm run backend
```

Open http://127.0.0.1:5301. What the page offers depends on the party you connect as: the registry admin mints tokens and confirms burns, and a holder sends, asks to burn, and accepts what it is sent.

Connect with Sandtable's wallet, as your own dApp would:

1. In Sandtable, open **Wallet**, then **Connect a dApp**, and copy the wallet's URL.
2. In the app, paste it and choose **Connect wallet**.
3. In Sandtable, under **Waiting for you**, pick **registry-admin** as the account the app acts as, and choose **Approve**.

Now offer 50 DEMO to dave under **Mint**. The transaction waits in Sandtable for you to approve it, as every transaction the app sends will. The app never holds a ledger access token: the wallet acts for it.

To act as dave, change the connection's primary account to dave in Sandtable's **Wallet**, under **dApps**, and the app follows. Accept the 50 DEMO, then ask to burn 5 of them. Switch back to registry-admin and confirm the burn under **Burns to confirm**.

To try the app without approving each step, choose an account under **As an example account** instead: the registry's backend then logs in to the ledger as that account, with the access token `scripts/config.json` holds for it, and actions run without asking you.

## 7. See it in Sandtable

Open the address `sandtable start` printed.

1. **Network.** The three apps appear as named outlines around their validators. Select **Wallet A** for its panel: its validator, its parties, its users, and the token.
2. **Ledger, then Live.** The transfers of step 5 are there, and the app's. The **Apps** column says which apps each one touched: alice to bob is between the Token registry and Wallet A, and alice to carol between all three. The registry signs every holding of its token, so its validator takes part in every transfer.
3. **The app filter.** Under **Apps** in the sidebar, choose **Wallet B**. Every screen now shows only Wallet B's part of the network: alice to bob is gone, and alice to carol stays.
4. **Privacy.** Choose **Show everything** to turn the filter off, select alice to bob, and choose **Privacy view: who saw it**. Wallet B's validator holds nothing of it: only the validators of the parties in a transaction see it.
5. **Wallet, then Transactions.** What the registry's app sent through the wallet, each with its outcome, and a link to its update on the Ledger screen.
6. **Connect.** Each app's endpoints, party ids, and users, grouped by app. This is what you give your own app's backend or UI.

## 8. Stop it

```sh
sandtable down
```

Then press Ctrl-C where `sandtable start` runs, and where the registry's backend runs. `down` stops the network and keeps its data, and `sandtable start .` brings it back with the same parties and balances.

## How the example is made

The example is three apps, each described in an app spec of its own, as it would be in its own repository. `sandtable.json` puts them on one network:

```json
{
  "apiVersion": "sandtable/v2",
  "name": "tokens",
  "stack": "splice-0.10.3",
  "runtime": { "layout": "shared", "portBase": 22000 },
  "synchronizer": { "id": "global" },
  "apps": [{ "path": "registry/sandtable.app.json" }, { "path": "wallet-a/sandtable.app.json" }, { "path": "wallet-b/sandtable.app.json" }]
}
```

An app spec says which validators run the app, and the parties, users, and packages to create on them. Wallet A's:

```json
{
  "apiVersion": "sandtable-app/v1",
  "app": "wallet-a",
  "title": "Wallet A",
  "synchronizer": "global",
  "validators": [{ "id": "wallet-a" }],
  "seed": {
    "parties": [
      { "alias": "alice", "on": "wallet-a" },
      { "alias": "bob", "on": "wallet-a" }
    ],
    "users": [
      { "id": "alice-app", "on": "wallet-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" },
      { "id": "bob-app", "on": "wallet-a", "rights": [{ "actAs": "bob" }], "primaryParty": "bob" }
    ],
    "dars": [{ "path": "../dars/openzeppelin-token-cip112-v1-0.1.0.dar", "on": ["wallet-a"] }]
  }
}
```

The scripts in `scripts/` are the apps' own code, which Sandtable does not run: they call each validator's JSON Ledger API with the values `sandtable env` wrote. A transfer takes two steps, as the token standard defines it: the sender's wallet asks the registry's transfer factory to send, and the receiver's wallet accepts.

`registry/` is the registry's app, which Sandtable does not run either. Its backend serves the API the token standard asks of every token registry: a wallet calls it before it sends or answers a transfer, for the contract to exercise and for the contracts its own validator cannot see, which the registry hands over as disclosures. Its UI reaches the ledger with the dApp SDK, through Sandtable's wallet, or through the backend.

## Next

- [A network composed of apps](../concepts/spec.md#a-network-composed-of-apps): write an app spec for your own app, and add it to a network.
- [Connect your app](../apps/connect.md): every value your app can get from Sandtable, as JSON, environment variables, or a config file of your own.
- [Test with a wallet](../apps/wallet.md): connect your own dApp to Sandtable's wallet, as the registry's app does.
- [Using the UI](../ui/opening.md): each screen, and what the app filter keeps on it.
- [Troubleshooting](../reference/troubleshooting.md), if something does not come up.
