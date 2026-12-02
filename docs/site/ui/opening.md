# Opening the UI

The web UI is a page the daemon serves, on the same address as its API. It talks only to the daemon.

## Open it

When the daemon starts, it prints an address with a session token:

```text
http://127.0.0.1:52011/#token=Xr7…
```

Open it in a browser. The page reads the token from the address once, keeps it for this tab only, in session storage, and removes it from the address bar. Every request it makes carries the token in a header, never in the address.

- **A new tab needs the token again.** Open the printed address in it.
- **A page opened without a token** says so, and shows the form of the address to open.
- **A restarted daemon has a new token**, unless you start it with `SANDTABLE_SESSION_TOKEN` set to a value of at least 16 characters. A tab with the old token shows a banner that the daemon refused it: open the new address.

The daemon serves the UI from `apps/web/dist`. If you have not built it, it serves only its API. Build it with `npm run build -w apps/web`.

## Around the screens

- **The sidebar** lists the screens: Network, Connect, Apps, Wallet, Deploy, Ledger, Topology, Permissions, and Agents. Below 900 pixels wide it folds into a top bar with a menu.
- **Guide**, under the screens when the example has a guide, opens it in a panel beside every screen: beside the screen from 1200 pixels wide, over it below, and from the book icon in the top bar on a phone. It stays open while you move between screens and when you reload the tab. See [Follow a guide](../apps/guide.md).
- **At its foot**: the network's name and layout, whether live updates arrive (**Live**, **Connecting**, **Reconnecting**, **Offline**, or **Token rejected**), memory against what Docker has, and the theme: the system's choice, light, or dark.
- **Live updates.** The page keeps one event stream open to the daemon. A change made anywhere, in another tab or from the CLI, shows up without a reload. After the stream reconnects, the page reads the network and the plans again, in case it missed something.
- **Unknown is never empty.** When a read fails, a screen keeps the last data it had, says from when, and says what failed. It never shows an empty network or a zero it could not read.

## With the dev server

To work on the UI itself, run Vite's dev server against a running daemon. The daemon accepts requests only from its own origin, so start it with the dev server's origin allowed:

```sh
node apps/daemon/src/main.ts --root my-net --dev-origin http://127.0.0.1:5173
SANDTABLE_DAEMON_URL=http://127.0.0.1:<daemon port> npm run dev -w apps/web
```

Then open `http://127.0.0.1:5173/#token=<token>`, with the daemon's token. The dev server always uses port 5173, and fails rather than move to another port the daemon would refuse.

Without `SANDTABLE_DAEMON_URL`, the dev server runs the UI on an in-page mock of the daemon, with made-up data and a banner that says so. Reloading starts it over.

## Screens

- [Network](network.md): the network, its units, plans, logs, endpoints, and tokens.
- [Connect](../apps/connect.md#the-connect-screen): what your application needs to reach each validator: endpoints, party ids, users, a token for a user, snippets, and the network's `.env` and `env.json`.
- [Apps](../apps/open.md#the-apps-screen): the example's apps with their addresses and status, the ledger calls each made, and the review of what the example brings, with the button that approves it.
- [Wallet](../apps/wallet.md): Sandtable's CIP-103 wallet for the dApps you test: its endpoint and a snippet for the dApp SDK, the connections and transactions that wait for your approval, the connected dApps, recent transactions, and the accounts.
- [Topology](topology.md): party hosting, package vetting, synchronizer members, topology transactions.
- [Deploy](deploy.md): DARs, parties, users, and command submission.
- [Ledger](ledger.md): updates, transaction trees, active contracts with their fields, contracts' lifecycles, workflows, the live view, and the privacy view.
- [Permissions](permissions.md): users, rights, and what a user may do.
- [Agents](../agents/mcp.md): the coding agents that may use Sandtable through MCP, their access, and revoking them.
