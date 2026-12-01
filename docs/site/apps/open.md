# Open an example

An example is a folder with a `sandtable.json` that declares a network, the DARs it deploys, and one or more apps: a UI as static files that acts as the example's parties. Opening it brings the network up and serves each app's UI on its own address, connected to its validators, with nothing to configure and no token in the page.

```sh
npx sandtable open ./hello
```

## What opening does

1. **Checks the folder.** The spec must be valid and every file it names must be there, as `sandtable check` says. If not, it prints every problem and starts nothing.
2. **Starts Sandtable** for the folder, as a child process, and stays in the foreground. If Sandtable already runs for that network, it uses that one and leaves it running afterwards.
3. **Shows the review**: everything the example brings, described [below](#the-review).
4. **Asks you to approve it.** Answer `y`, or give `--yes` to approve without being asked. Without a terminal to ask at, `--yes` is needed. If you do not approve, Sandtable stops again and nothing of the example has run.
5. **Brings the network up**, as `sandtable up` does: it prints the plan and what its steps interrupt before it approves them. Steps that delete data still need `--approve-destructive`.
6. **Prints the addresses**: Sandtable's own, with its session token in the fragment, and each app's.

```text
Sandtable: http://127.0.0.1:52817/#token=…
  Hello, Canton: http://127.0.0.1:20300/ (serving). Serving ui and passing its ledger calls to bank-a, bank-b.
```

Ctrl-C stops Sandtable and the app gateways. The network's containers keep running, as they do whenever Sandtable stops: run `sandtable down` before Ctrl-C to stop them.

## The review

Before anything of an example is served, Sandtable shows what it brings:

| Section | Says |
| --- | --- |
| Units | The super validator and each validator the network gets |
| DARs | Each file, its sha256, its size, its main package's name and version as its manifest names them, and the validators it is uploaded to |
| Apps | Each app's UI folder with its number of files and their size, the validators it reaches, and the users it acts as. Symbolic links in the folder are counted and never served |
| Parties and users | The parties the seed allocates, and each user with its rights |
| Guide | The guide's file, which Sandtable shows beside its screens: see [Follow a guide](guide.md) |
| Fingerprint | One sha256 over all of the above |

`sandtable open` prints it, the **Apps** screen shows it, and `sandtable apps review` prints it as JSON. A file the spec names that is missing or cannot be read is a problem with its path in the spec, and the example cannot be approved until it is fixed.

## Approval

Approving records the fingerprint in `.sandtable/<network>/trust.json`, readable by you only. The fingerprint covers:

- the spec, as its revision: the hash of what it says, so reformatting the file changes nothing;
- every DAR the seed names;
- every file in every app's UI folder;
- the guide.

Change any of them, and the example needs approval again: its app gateways answer 403 until you approve it, and the Apps screen and `sandtable open` say what changed, such as `UI file ui/app.js`. A UI file is served only when its bytes are the ones you approved.

Only you approve, from the Apps screen or with `sandtable open`. The route, `POST /api/apps/approve`, is for your session only: an agent connected over MCP can read the review and the apps, and never approves an example.

> **Note** Approving serves the example's UI and lets it act as the users it declares. It does not start the network by itself: bringing the network up is a plan of its own, which says what it interrupts first.

## The app gateway

Each app is served on its own loopback port, `http://127.0.0.1:<port>/`. That is a different origin from Sandtable's own page, so the app's page can never read Sandtable's session token, and it holds no ledger token of its own: the gateway adds one to each ledger call, for a user the app declares.

| Path | Answers |
| --- | --- |
| `/` and every other path | The app's UI files. A path without a file extension that matches no file gets `index.html`, for single-page apps. Nothing outside the UI folder is served |
| `/sandtable/app.json` | The network, the app's validators with their parties by alias, and the users it may act as with their rights. No secret |
| `/sandtable/ledger/<unit>/<user>/<path>` | Passed to the unit's JSON Ledger API as `/<path>`, with the query string, and with a token for the user added. Bodies stream both ways, and WebSockets are passed through: the gateway adds the token as the subprotocol `jwt.token.<token>` next to `daml.ws.auth`, as the JSON Ledger API asks |

`app.json` looks like this:

```json
{
  "version": 1,
  "app": { "id": "hello", "title": "Hello, Canton" },
  "network": "demo",
  "units": [{ "id": "bank-a", "parties": { "alice": "alice::1220…" } }],
  "users": [{ "id": "alice-app", "unit": "bank-a", "primaryParty": "alice", "actAs": ["alice"], "readAs": [] }]
}
```

So a page acts as alice by calling relative paths, with no configuration, no CORS, and no token:

```ts
const app = await (await fetch("/sandtable/app.json")).json();
const end = await (await fetch("/sandtable/ledger/bank-a/alice-app/v2/state/ledger-end")).json();
```

The gateway refuses, with `{ "error": { "code", "message" } }`:

| Answer | When |
| --- | --- |
| 403 `forbidden` | The example is not approved as it is now, or the user is not one the app declares |
| 404 `not-found` | The unit is not one the app reaches |
| 403 `forbidden-origin` | A browser sends the call from a web page elsewhere, or from another app's page: its `Origin` is not on `127.0.0.1` or `localhost`, or the browser marks it as from another site (`Sec-Fetch-Site`) |
| 502 `node-unreachable` | The unit is not created yet, is parked, or its JSON Ledger API does not answer. The message names the unit and its address |

**While you write a UI**, run your own dev server and let it forward `/sandtable` to the app's gateway. The page then calls the same relative paths. With Vite:

```ts
// vite.config.ts
export default { server: { proxy: { "/sandtable": { target: "http://127.0.0.1:20300", changeOrigin: true, ws: true } } } };
```

`changeOrigin` makes the forwarded call name the gateway as its host, which the gateway requires. Its `Origin` stays the dev server's, which the gateway accepts because it is on loopback, and the browser took the call for one from the page's own origin. The gateway still refuses everything until the example is approved.

## Ports

A plan gives each app a port and the lock, `sandtable.lock.json`, records it, so an app's address is the same after a restart and on every machine that uses the lock. The apps share one block of 100 ports after the units' blocks, which the spec's port rules count: every port stays below the operating system's ephemeral range. A unit added later never takes that block.

A gateway starts once its app has a port and every validator it reaches has been created, and stops when that is no longer so or the app leaves the spec. If another program holds its port, the Apps screen says so, and Sandtable tries again every few seconds.

## The Apps screen

**Apps**, right after **Connect** in the sidebar, shows:

- each app with its title, its status, its address with an **Open** button, its UI folder, its validators, and its users. The status is serving, not approved, waiting for its validators, no port yet, or cannot listen;
- whether the example is approved, and what changed since, if it did;
- **Calls**: the ledger calls each app made through its gateway, described [below](#the-call-log);
- the review, laid out section by section, with **Approve and serve**, which says what approving does before it runs.

The guide is named in the header. **Guide** in the sidebar opens it in a panel beside every screen: see [Follow a guide](guide.md).

## The call log

The app gateway records every call an app makes under `/sandtable/ledger/`, whether it passed it to the node or refused it. The Apps screen lists them per app under **Calls**, newest first, as they happen:

| Shows | |
| --- | --- |
| When, and how long | The time the call arrived, and how long until its answer ended. A WebSocket counts until its handshake |
| Who and where | The user the app acted as, and the validator |
| What | The method and the JSON Ledger API path, without the query string. For a submission, each command's template and choice |
| How it ended | The status. A submission that succeeded links to its transaction on the Ledger screen. A failure shows its error as the node gave it, such as `CONTRACT_NOT_FOUND` and the node's message, or the gateway's own refusal, such as `forbidden` for a user the app does not declare |

Sandtable keeps the last 500 calls per app in memory, so the log starts over when Sandtable restarts. It never records a token, and of a request's body only each command's template, choice, and the size of its arguments, never the arguments themselves.

`sandtable apps calls [app]` prints the same, and `GET /api/apps/calls` answers it. Each new call is also sent on the event stream, on the topic `apps/calls`.

## Checking an example

`sandtable check` is for an example's author. It needs no daemon:

```sh
npx sandtable check ./hello
```

It checks that the spec is valid, that every file it names exists (each DAR, each app's UI folder with its `index.html`, the guide), and that each app's users are seeded on one of its validators. It prints every problem with its path in the spec, and exits with 0 when there is none. It also warns about a link in the guide that leads to no Sandtable screen, app, validator, or party; a warning does not stop the example from opening.

```text
/home/me/hello/sandtable.json has 2 problems:
  sandtable.json apps.0.users.1: "carol-app" is not seeded (seed.users) on any of the app's units: bank-a, bank-b
```

## In the spec

```json
"apps": [
  { "id": "hello", "title": "Hello, Canton", "ui": { "dir": "ui" }, "on": ["bank-a", "bank-b"], "users": ["alice-app", "bob-app"] }
],
"guide": "GUIDE.md"
```

| Field | Holds |
| --- | --- |
| `apps[].id` | The app's id, with the rule of a unit id |
| `apps[].title` | Its name in Sandtable. Defaults to the id |
| `apps[].ui.dir` | The folder of UI files, relative to the spec and inside its folder. It must hold `index.html` |
| `apps[].on` | The validators whose JSON Ledger API it reaches |
| `apps[].users` | The ledger users it may act as, each seeded on one of those validators |
| `guide` | The walkthrough, a Markdown file relative to the spec, shown in the guide panel. See [Follow a guide](guide.md) |

Every field is in the [spec reference](../reference/spec-fields.md).
