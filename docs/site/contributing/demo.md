# The demo, for UI work

The demo is for working on Sandtable's UI without Docker. It runs the real daemon, layout, units, and features on the testkit's fake nodes and brings up a small network through the daemon's own API. It then fills the network with ledger activity, so every screen has something to show in a few seconds.

## Start it

From the repository, after `npm install`:

```sh
npm run build -w apps/web
npm run demo
```

The demo prints an address with a token, such as:

```text
Sandtable demo: network demo on fake nodes, no Docker (default scenario, up in 2.8 s, 42 transactions)

  Open:    http://127.0.0.1:4600/#token=Xr7…

  CLI:     sandtable status --root /var/folders/.../st-demo-tEoMoe
```

Open the address in a browser. The token after `#token=` is the session's key, and the page keeps it for that tab and removes it from the address bar.

Press Ctrl-C to stop the demo, which then removes its temporary folder.

## What is in it

- An SV named `global`, and three validators: `bank-a`, `bank-b`, and `issuer`. `issuer` runs an [app](../concepts/spec.md#a-network-composed-of-apps), the **Share registry**, declared with its party `carol` and its users in an app spec of its own, `registry.app.json`. `bank-a` and `bank-b` are the traders' banks and belong to no app, so the [app filter](../ui/opening.md#filtering-by-app) has something to keep and something to leave out.
- Three parties, `alice`, `bob`, and `carol`, one on each validator, and a fourth, `dave`, added after the start the way you would add one from the Deploy screen.
- Seed users with rights, the validators' wallet users, and an `ops-dashboard` user. One right the spec declares is revoked, so the Permissions screen has a difference to show.
- A DAR with templates on every validator, so the Submit tab can build forms from its types.
- About forty transactions: shares and cash issued by carol, trades between alice and bob that carol settles, a dividend, and private notes. Each validator sees only its own parties' events.

Every 20 seconds a little more trading happens, so the screens keep changing.

## Options

| Option | What it does |
| --- | --- |
| `--scenario busy` | Also parks `issuer`, and leaves a plan that adds `bank-c` waiting for your approval |
| `--port <n>` | The daemon's port. 4600 by default; `0` picks any free port |
| `--still` | No new activity after the start |
| `--dev-origin <origin>` | The web dev server's origin the daemon accepts. `http://127.0.0.1:5173` by default; `none` for none |
| `--daml <dir>` | Adds a Daml project, such as `samples/hello/daml`. The folder is copied into the demo's project folder as `daml/`, and its DAR is seeded on `bank-a` and `bank-b`, so the Deploy screen's **Watch** tab has a project to rebuild with your `dpm`. Edit the copy, under the project folder the demo prints. Like a participant, the demo's fake nodes refuse a changed package whose version did not change |

Pass options after `--`:

```sh
npm run demo -- --scenario busy --port 0
```

## Use the CLI on it

The demo prints the project folder it made, which you pass to the CLI with `--root`:

```sh
sandtable status --root /var/folders/.../st-demo-tEoMoe
sandtable plans --root /var/folders/.../st-demo-tEoMoe
sandtable updates bank-a --root /var/folders/.../st-demo-tEoMoe
```

## Without building the UI

If `apps/web/dist` does not exist, the demo serves only its API. In that case, run the web dev server against it in another terminal:

```sh
SANDTABLE_DAEMON_URL=http://127.0.0.1:4600 npm run dev -w apps/web
```

Then open `http://127.0.0.1:5173/#token=<token>`, with the token the demo printed.

## What it does not show

Every node in the demo is a fake, so the demo tells you nothing about real images, Compose, or timings. It also does not show traffic, a "not linked then" cell in the privacy view (every validator joins before the first transaction), or more than one synchronizer.
