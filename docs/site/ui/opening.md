# Opening the UI

The web UI is a page the daemon serves on the same address as its API, and it talks only to the daemon.

## Open it

`sandtable start` prints an address with a session token as soon as the daemon it starts answers. When you run the daemon by itself, `sandtable daemon` prints one too:

```text
http://127.0.0.1:52011/#token=Xr7…
```

Open it in a browser. The page reads the token from the address once, keeps it in session storage for this tab only, and removes it from the address bar. Every request it makes sends the token in a header and leaves it out of the address.

- **A new tab needs the token again**, so open the printed address in it.
- **A page opened without a token** says so, and shows the form of the address to open.
- **A restarted daemon has a new token**, unless you start it with `SANDTABLE_SESSION_TOKEN` set to a value of at least 16 characters. A tab that still has the old token shows a banner saying the daemon refused it, and you need to open the new address.

The daemon serves the UI from `apps/web/dist`. Until you build it with `npm run build -w apps/web`, the daemon serves only its API.

## Around the screens

- **The sidebar** lists the screens: Network, Ledger, Workflows, Topology, Traffic, Permissions, Deploy, Connect, Wallet, and Agents. Below 900 pixels wide, it folds into a top bar with a menu.
- **At its foot** are the network's name and layout, and whether live updates arrive: **Live**, **Connecting**, **Reconnecting**, **Offline**, or **Token rejected**. The foot also shows memory against what Docker has, and the theme, which can be the system's choice, light, or dark.
- **Live updates.** The page keeps one event stream open to the daemon, so a change made anywhere, in another tab or from the CLI, shows up without a reload. After the stream reconnects, the page reads the network and the plans again in case it missed something.
- **When a read fails**, a screen keeps the last data it had and says when that data is from and what failed. It never shows an empty network, or a zero it could not read.

## Filtering by app

When the network is composed of [apps](../concepts/spec.md#a-network-composed-of-apps), the sidebar lists them under **Apps**. Choose one to show only what belongs to it on every screen, choose more to add them, and choose an app that is already chosen to take it away.

- The filter is part of the address, as `?app=registry`, or `?app=registry&app=dex` for two apps. A link you share or open in a new tab keeps it, and so does moving between screens.
- While the filter is on, a bar over every screen names the apps it keeps, and **Show everything** turns it off. If the address names an app the network does not have, the page says so and offers to remove that app from the filter.
- The validators that run an app belong to it, and so do the parties, users, and DARs its app spec declares. The parties and users on its validators belong to it too, including the parties its backend allocates as it runs. A transaction belongs to each app whose validators saw it or whose parties are in it, so a transaction between two apps shows under both.
- These screens apply the filter: [Network](network.md#the-app-filter), [Connect](../apps/connect.md#the-connect-screen), [Wallet](../apps/wallet.md#accounts-by-app), [Deploy](deploy.md#the-app-filter), [Ledger](ledger.md#live), [Topology](topology.md#the-app-filter), and [Permissions](permissions.md#the-app-filter). On the Ledger screen, the live view also marks the updates between apps. Each of these pages says what the filter keeps on its screen.

## With the dev server

To work on the UI itself, run Vite's dev server against a running daemon. The daemon accepts requests only from its own origin, so start it with the dev server's origin allowed:

```sh
node apps/daemon/src/main.ts --root my-net --dev-origin http://127.0.0.1:5173
SANDTABLE_DAEMON_URL=http://127.0.0.1:<daemon port> npm run dev -w apps/web
```

Then open `http://127.0.0.1:5173/#token=<token>` with the daemon's token. The dev server always uses port 5173, and it fails rather than move to another port, which the daemon would refuse.

Without `SANDTABLE_DAEMON_URL`, the dev server runs the UI against an in-page mock of the daemon, with made-up data and a banner that says so. Reloading the page starts the mock over.

## Screens

- [Network](network.md): the network, its units, plans, logs, endpoints, and tokens.
- [Connect](../apps/connect.md#the-connect-screen): the endpoints, party ids, users, a token for a user, snippets, and the network's `.env` and `env.json`, which is what your application needs to reach each validator.
- [Wallet](../apps/wallet.md): Sandtable's CIP-103 wallet for the dApps you test, with its endpoint and a snippet for the dApp SDK, the connections and transactions that wait for your approval, the connected dApps, recent transactions, and the accounts.
- [Topology](topology.md): party hosting, package vetting, synchronizer members, topology transactions.
- [Deploy](deploy.md): DARs, parties, users, and command submission.
- [Ledger](ledger.md): updates, transaction trees, active contracts with their fields, contracts' lifecycles, lineage, the live view with each transaction's workflow step, and the privacy view.
- [Traffic](traffic.md): what the synchronizer charges, what each transaction cost, every member's traffic, and MainNet's prices.
- [Permissions](permissions.md): users, rights, and what a user may do.
- [Agents](../agents/mcp.md): the coding agents that may use Sandtable through MCP, their access, and revoking them.
