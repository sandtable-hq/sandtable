# Open an example

An example is a folder with a `sandtable.json` that declares a network, the DARs it deploys, and one or more apps: a UI as static files that acts as the example's parties. Opening it brings the network up and serves each app's UI on its own address, connected to its validators, with nothing to configure and no token in the page.

Open it from a folder, a git repository, or a single spec URL, or open the hello example that ships with Sandtable:

```sh
npx sandtable open hello
npx sandtable open ./my-example
npx sandtable open https://github.com/acme/vaults
npx sandtable open https://github.com/acme/vaults#v1.2.0
npx sandtable open https://example.com/vaults/sandtable.json
```

## What opening does

1. **Gets the example's folder**, as described [below](#where-an-example-comes-from): a folder is used where it is, a git URL is cloned with your git, and a spec URL is downloaded. Before git runs, it says what it runs.
2. **Downloads the files the spec names by URL**, each checked against its sha256 before it is used. A file whose checksum differs stops here, and nothing starts. See [Files named by URL](#files-named-by-url).
3. **Checks the folder.** The spec must be valid and every file it names must be there, as `sandtable check` says. If not, it prints every problem and starts nothing.
4. **Adds it to your recent examples.** See [Recent examples](#recent-examples).
5. **Starts Sandtable** for the folder, as a child process, and stays in the foreground. If Sandtable already runs for that network, it uses that one and leaves it running afterwards. It prints Sandtable's address right away, so you can watch the network come up there while the command runs.
6. **Shows the review**: everything the example brings, described [below](#the-review).
7. **Asks you to approve it.** Answer `y`, or give `--yes` to approve without being asked. Without a terminal to ask at, `--yes` is needed. If you do not approve, Sandtable stops again and nothing of the example has run.
8. **Brings the network up**, as `sandtable up` does: it prints the plan and what its steps interrupt before it approves them, then follows it. Steps that delete data still need `--approve-destructive`. A first start takes about five minutes.
9. **Prints the addresses**: Sandtable's own, with its session token in the fragment, and each app's.

```text
Sandtable: http://127.0.0.1:52817/#token=…
  Hello, Canton: http://127.0.0.1:20300/ (serving). Serving ui and passing its ledger calls to bank-a, bank-b.
```

Ctrl-C stops Sandtable and the app gateways. The network's containers keep running, as they do whenever Sandtable stops: run `sandtable down` before Ctrl-C to stop them.

One network runs at a time. To switch to another example, stop this one with Ctrl-C, then open the other.

## Where an example comes from

| You give | Sandtable |
| --- | --- |
| A folder, or its `sandtable.json` | Uses it where it is |
| A git URL: `https://…`, `ssh://…`, `file://…`, or `git@host:owner/repo.git` | Clones it with your own git: `git clone --depth 1 --no-recurse-submodules`. `#<ref>` at the end picks a branch or a tag, as in `https://github.com/acme/vaults#v1.2.0`. The repository has its `sandtable.json` at its root |
| A spec URL: an `https://` or `file://` URL of a `.json` file | Downloads the spec, at most 1 MiB, as `sandtable.json`, then the files it names by URL |
| `hello`, when no folder of that name is where you run it | Copies the hello example that ships with Sandtable into your Sandtable home, and uses that copy, your changes included, the next time. `--into <folder>` copies it elsewhere; `--update` is refused, since the copy is yours. The Examples view of the Apps screen takes `hello` too |

Plain `http://` is taken only on `127.0.0.1`, `localhost`, and `[::1]`, for a server of your own while you write an example. A URL with a password in it is refused: give credentials to git's credential helper or ssh instead. git never asks at the terminal: a private repository needs a credential helper or an ssh key that git can use on its own.

### Your Sandtable home

What Sandtable clones, downloads, or copies goes into your Sandtable home, `~/Sandtable`. Set `SANDTABLE_HOME` to use another folder.

| Path | Holds |
| --- | --- |
| `examples/<name>/` | Each example from a URL, and your copy of hello. `<name>` is the repository's name, with `-<ref>` when the URL names one (`vaults-v1.2.0`), the folder of the spec URL (`vaults` for `…/vaults/sandtable.json`), or `hello` |
| `cache/sha256/` | Every file a spec names by URL, kept by its checksum and read-only, so the next example that names the same bytes needs no download |
| `recent.json` | Your recent examples, readable by you only |

`--into <folder>` clones or downloads into that folder instead. A folder that is empty or missing is taken; one that holds anything else stops `open`. In the home, a name taken by something else is never touched: the next free name is used, `vaults-2`.

### Opening it again

The same URL opens the same folder again, as it is: Sandtable does not fetch anything new on its own. `--update` fetches what is new: a clone is pulled fast-forward only, so nothing of yours is rewritten, and a spec URL is downloaded again. A clone at a tag stays where it is. When the example changed, its fingerprint changed, so `open` shows the review again and asks you to approve it before anything is served.

Sandtable records where each folder came from in `.sandtable/source.json` inside it. The `.sandtable` folder of an example is ignored by git, so a clone's `git status` stays clean.

## Files named by URL

A spec published on its own names its files by URL, each with its sha256: a DAR, an app's UI as a zip archive, and the guide. See [Write an example](write.md#publish-it-as-one-spec-url). For each one, `open` and `check`:

1. use the copy in the example's folder, `.sandtable/_downloads/<sha256>`, when its checksum is right;
2. or take it from the cache in your home, checked again;
3. or download it: https, or http on this machine only, also after a redirect, at most 256 MiB for a DAR or an archive and 512 KiB for a guide, within two minutes. Its sha256 is checked before anything keeps it. One that differs stops `open` and names both checksums:

```text
sandtable.json seed.dars.0.sha256: https://example.com/vaults-1.0.0.dar has sha256 9f2c…, but the spec says 41ab…. Nothing of it was kept
Nothing was started.
```

A UI archive is unpacked into its own folder, only after it matches. An archive that holds a symbolic link, anything but files and folders, a path that leads out of it, the same name twice, more than 5,000 entries, or more than 256 MiB, is refused whole, and nothing of it is kept.

A DAR named by path may carry a `sha256` too. Then `check`, `open`, the review, and the seed refuse a file with any other.

## Recent examples

Every example you open is added to your recent examples, with where it came from. `sandtable open` without an argument lists them and asks which one to open:

```text
Your recent examples, newest first:
   1. vaults  opened 2 hours ago
      sandtable open /Users/me/Sandtable/examples/vaults
      from https://github.com/acme/vaults
   2. hello  opened on 2026-11-30
      sandtable open /Users/me/code/sandtable/examples/hello
Open which one? A number from 1 to 2, or Enter for none:
```

Without a terminal to ask at, it prints the list and stops. `sandtable examples` prints the list, and `sandtable examples --json` prints it as JSON.

## The review

Before anything of an example is served, Sandtable shows what it brings:

| Section | Says |
| --- | --- |
| Units | The super validator and each validator the network gets |
| DARs | Each file, or its URL, its sha256, whether that is the sha256 the spec gives, its size, its main package's name and version as its manifest names them, and the validators it is uploaded to |
| Apps | Each app's UI folder, or the archive it came from, with its number of files and their size, the validators it reaches, and the users it acts as. Symbolic links in the folder are counted and never served |
| Parties and users | The parties the seed allocates, and each user with its rights |
| Guide | The guide's file, or its URL, which Sandtable shows beside its screens: see [Follow a guide](guide.md) |
| Fingerprint | One sha256 over all of the above |

`sandtable open` prints it, the **Apps** screen shows it, and `sandtable apps review` prints it as JSON. A file the spec names that is missing or cannot be read is a problem with its path in the spec, and the example cannot be approved until it is fixed.

## Approval

Approving records the fingerprint in `.sandtable/<network>/trust.json`, readable by you only. The fingerprint covers:

- the spec, as its revision: the hash of what it says, so reformatting the file changes nothing. It holds every URL and sha256 the spec names;
- every DAR the seed names, by its path or its URL;
- every file in every app's UI folder, or unpacked from its archive;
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

**Apps**, right after **Connect** in the sidebar, has two views: **This example** and **Examples**. This example shows:

- each app with its title, its status, its address with an **Open** button, its UI folder, its validators, and its users. The status is serving, not approved, waiting for its validators, no port yet, or cannot listen;
- whether the example is approved, and what changed since, if it did;
- **Calls**: the ledger calls each app made through its gateway, described [below](#the-call-log);
- the review, laid out section by section, with **Approve and serve**, which says what approving does before it runs.

The guide is named in the header. **Guide** in the sidebar opens it in a panel beside every screen: see [Follow a guide](guide.md).

## The Examples view

**Examples**, the second view of the Apps screen, at `/apps/examples`, shows:

- **Recent examples**, newest first: each one's network, when you opened it, where it came from, and the command that opens it, with a button that copies it. The one this Sandtable serves is marked, and a folder that is gone is said to be;
- **Look at another example**: paste a git URL, a spec URL, or a folder, and **Prepare**. Sandtable clones or downloads it into your home, as `open` does, downloads and checks the files its spec names by URL, and shows its review, what it did, and any problem. Nothing of it runs. **Fetch what is new** pulls a clone that is there already, or downloads the spec again.

To switch to a prepared example, stop this one with Ctrl-C in the terminal running `sandtable open`, then run the command the screen shows. One network runs at a time, so the screen never stops or starts one itself.

Both are for your session only: an agent connected over MCP cannot list your examples or clone into your home. The routes are `GET /api/apps/examples` and `POST /api/apps/examples/prepare`.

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

It checks that the spec is valid, that every file it names exists (each DAR, each app's UI folder with its `index.html`, the guide), that a DAR has the sha256 its entry gives, and that each app's users are seeded on one of its validators. A file named by URL is downloaded and checked first, as `open` does. It prints every problem with its path in the spec, and exits with 0 when there is none. It also warns about a link in the guide that leads to no Sandtable screen, app, validator, or party; a warning does not stop the example from opening.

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
| `apps[].ui.archive` | Instead of `dir`: `{ "url", "sha256" }` of a zip archive of the UI's files, with `index.html` at its root |
| `apps[].on` | The validators whose JSON Ledger API it reaches |
| `apps[].users` | The ledger users it may act as, each seeded on one of those validators |
| `guide` | The walkthrough, a Markdown file relative to the spec, or `{ "url", "sha256" }`, shown in the guide panel. See [Follow a guide](guide.md) |

A seed DAR may be `{ "url", "sha256", "on" }` instead of `{ "path", "on" }`, and a DAR by path may carry a `sha256`.

Every field is in the [spec reference](../reference/spec-fields.md).
