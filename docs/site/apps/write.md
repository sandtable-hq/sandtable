# Write an example

An example is a repository that someone opens with Sandtable to get a network, your Daml model on it, your UI connected to it, and a guide through what happens. You write it in your own repository, and nobody edits Sandtable to run it.

Start from the template: `sandtable new my-example` copies it into a new folder and names the network after it. It is also `examples/template/` in the Sandtable repository. Look at the hello example for a finished one: `sandtable open hello` opens a copy of it, and the repository has it in `examples/hello/`.

## What an example holds

| Path | Holds |
| --- | --- |
| `sandtable.json` | The network, its [seed](../concepts/seed.md), the apps, and the guide |
| `daml/` | Your Daml package, `daml.yaml` and its sources, and the DAR built from them, committed |
| `ui/` | Your app as static files: `index.html` and whatever it loads |
| `ui/sandtable.js` | The client module that connects the app to the ledger. Copied from the template, unchanged |
| `ui/wallet.js` | Optional. A client for Sandtable's [wallet](wallet.md), for a UI that acts through a CIP-103 wallet as a dApp does. Copied from the template, unchanged, when you use it |
| `GUIDE.md` | The walkthrough |
| `README.md` | What the example shows, and the DAR's checksum |

`sandtable new <folder>` starts one, or copy `examples/template/` into a new repository. As it is, alice on bank-a sends bob on bank-b a note, and bob acknowledges it.

## Declare the app and the guide

Next to `units` and `seed`, the spec names the example's apps and its guide:

```json
"apps": [
  {
    "id": "my-example",
    "title": "My example",
    "ui": { "dir": "ui" },
    "on": ["bank-a", "bank-b"],
    "users": ["alice-app", "bob-app"]
  }
],
"guide": "GUIDE.md"
```

| Field | Holds |
| --- | --- |
| `apps[].id` | The app's id: 1 to 20 lowercase letters, digits, or hyphens, starting with a letter |
| `apps[].title` | Optional. The name Sandtable shows |
| `apps[].ui.dir` | The folder Sandtable serves, relative to `sandtable.json`. It holds `index.html` |
| `apps[].on` | The validators whose JSON Ledger API the app reaches. At least one |
| `apps[].users` | The ledger users the app may act as. Each is seeded, under `seed.users`, on one of the app's validators |
| `guide` | Optional. The walkthrough, relative to `sandtable.json` |

Both fields are optional: a spec without them is a network like any other.

Give each user the rights your app needs, and a primary party, in the seed:

```json
"users": [
  { "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" },
  { "id": "bob-app", "on": "bank-b", "rights": [{ "actAs": "bob" }], "primaryParty": "bob" }
]
```

Pick a `runtime.portBase` that no other network running at the same time uses. The template uses 25000 and the hello example 26000.

## How the app reaches the ledger

With `sandtable open`, Sandtable serves each app on its own address, `http://127.0.0.1:<port>/`, and on that address:

- `GET /sandtable/app.json` says what the app may reach: the network's name, the app's validators with their parties by alias, and its users with their rights as aliases. It holds no token.
- `/sandtable/ledger/<validator>/<user>/<path>` is forwarded to that validator's JSON Ledger API, `<path>` and all, with a token for that user. Only the app's validators and users are allowed.

So the page uses relative paths, needs no configuration, and never holds a token or an address. Party ids, which differ on every network, come from `app.json` by alias.

```json
{
  "version": 1,
  "app": { "id": "hello", "title": "Hello, Canton" },
  "network": "hello",
  "units": [{ "id": "bank-a", "parties": { "alice": "alice::1220…", "issuer": "issuer::1220…" } }],
  "users": [{ "id": "alice-app", "unit": "bank-a", "primaryParty": "alice", "actAs": ["alice"], "readAs": [] }]
}
```

## The client module

`ui/sandtable.js` wraps both: one ES module, no dependencies, no build step. Load it from a `<script type="module">`:

```js
import { connect } from "./sandtable.js";

const sandtable = await connect();
const alice = sandtable.as("alice-app");
const bob = sandtable.as("bob-app");

const { contractId } = await alice.create("#my-example:Main:Note", {
  sender: alice.party,
  receiver: sandtable.party("bob"),
  text: "Hello",
});
const notes = await bob.activeContracts({ templateIds: ["#my-example:Main:Note"] });
await bob.exercise("#my-example:Main:Note", contractId, "Acknowledge");
```

| Call | Does |
| --- | --- |
| `connect()` | Reads `/sandtable/app.json` |
| `sandtable.app`, `.network`, `.units`, `.users` | What `app.json` says. `app.title` is the id when the spec gives no title |
| `sandtable.party(alias)` | The party id of an alias, on whichever of the app's validators hosts it. `party(alias, unit)` looks on one |
| `sandtable.alias(partyId)` | The alias of a party id, or null |
| `sandtable.as(user)` | A ledger client acting as a declared user, on its validator. `as(user, unit)` when more than one of the app's validators seeds the user |
| `client.party`, `.actAs`, `.readAs` | The user's primary party, and the parties it may act and read as, as ids |
| `client.ledgerEnd()` | The validator's ledger end, an offset |
| `client.activeContracts({ templateIds, parties })` | The active contracts the user's parties are stakeholders of, at the ledger end, every page. Both are optional: by default every template, and every party the user may act or read as |
| `client.create(templateId, arguments)` | Creates a contract and waits for the transaction. Answers `{ contractId, updateId, offset, transaction }` |
| `client.exercise(templateId, contractId, choice, argument)` | Exercises a choice and waits. The argument defaults to `{}`. Answers `{ exerciseResult, updateId, offset, transaction }` |
| `client.submit(commands)` | Several commands as one transaction. Each is `{ CreateCommand: … }` or `{ ExerciseCommand: … }` |
| `client.get(path)`, `.post(path, body)`, `.request(method, path, body)` | Any other call of the JSON Ledger API, such as `client.get("/v2/users/alice-app/rights")` |

- **Template ids** go by package name: `#<name in daml.yaml>:<module>:<template>`. Contracts come back with the id the node gives, `<package id>:<module>:<template>`, and with `template`, the module and template alone, such as `Main:Note`.
- **Commands act as the user's primary party.** For a user without one, the module acts as the only party it may act as, or asks you to pass `{ actAs: [partyId] }`. Each call gets a new command id unless you pass `commandId`.
- **Shapes are the JSON Ledger API's**, version 2, as Sandtable itself sends and reads them: Daml values in its JSON encoding, so an `Int` is a string, and a transaction's events are `{ CreatedEvent }`, `{ ExercisedEvent }`, or `{ ArchivedEvent }`.

A failed call throws a `SandtableError`, with the HTTP `status`, the upstream or gateway `code`, such as `CONTRACT_NOT_FOUND`, and a message that says what to do:

| When | The message says |
| --- | --- |
| The page is not served by Sandtable's gateway | Open the example with `sandtable open` and use the app's address, or forward `/sandtable` from your dev server |
| The example is not approved yet | The gateway's own words: review it in Sandtable |
| Sandtable does not answer | Whether `sandtable open` still runs |
| The user lacks a right, or does not exist yet | To check `seed.users`, or wait for the seed |
| A contract is gone | It was archived or is not visible: read the active contracts again |
| The validator cannot serve the request | To look at the Network screen |

The module's tests in Sandtable's repository compare each request with what Sandtable's own adapter sends for the same call.

## Write the guide

`GUIDE.md` is Markdown, and Sandtable shows it in a panel beside its screens. Its `#` heading is the title, the text before the first `##` the introduction, and every `##` heading is a step. Write one step per thing to do: what to do in your app, then links to what to look at in Sandtable and what it shows there.

Links that start with `sandtable:` open a Sandtable screen, and `sandtable:app/<app id>` opens your app. In a step's links, `since=step` stands for "after the step started", so each step can point at exactly what it made:

```md
## 1. alice sends bob a note

In [the app](sandtable:app/my-example), pick **alice** and choose **Send**.

- [The transaction](sandtable:/ledger/units/bank-a/updates/latest?since=step): one created `Note`.
- [The same transaction on bank-b](sandtable:/ledger/units/bank-b/updates/latest?since=step): bob is a stakeholder.
- [bob's notes](sandtable:/ledger/units/bank-b/parties/bob/contracts?template=Main:Note).
```

- Say which validator to look at. Update ids are the same on every validator; offsets are not.
- Say what a party does not see, and why: that is what an example on several validators shows best. Link to the validator that received nothing.
- Name parties by their alias from `seed.parties`, and templates as `Module:Template`.

[Follow a guide](guide.md) lists every link and how `since=step` works. The hello example's guide, `examples/hello/GUIDE.md`, links every step to its transaction, who saw it, and the contracts it changed.

## Build the DAR

Build the package with `dpm` in `daml/`, and commit the DAR, so people open the example without Daml tools:

```sh
cd daml
dpm build -o my-example-0.1.0.dar
shasum -a 256 my-example-0.1.0.dar
```

- Point `seed.dars` at the file, and record its sha256 in your README. You may also give it in the entry, `{ "path": "./daml/my-example-0.1.0.dar", "sha256": "…", "on": [...] }`: then Sandtable refuses a file with any other, which catches a DAR rebuilt without a new version.
- `daml.yaml` names the Daml SDK you build with, `sdk-version`. `dpm version` lists the SDKs you have.
- A changed model has a new package id. Give it a new `version` in `daml.yaml` and the DAR a new name.
- Whether the stack's Canton accepts a DAR built with your SDK shows when the seed uploads it. Open the example once before you publish it.

The template's and the hello example's DARs are built with SDK 3.4.11.

### Rebuild as you edit: watch mode

While you change the Daml model, let Sandtable rebuild and upload it. Open the example, then turn watch mode on, on the Deploy screen's **Watch** tab or from the command line:

```sh
sandtable deploy watch start
```

From then on, saving `daml.yaml` or a `.daml` file in its `source` folder builds the package with your `dpm`, writes the DAR to the path `seed.dars` names, and uploads and vets it on the validators that entry names. Your app and Sandtable's screens see the new package within seconds. Watch mode finds `daml/` by itself: it is the nearest folder at or above the DAR whose `daml.yaml` names the DAR's package, so the spec needs nothing new. The **Watch** tab, or `sandtable deploy watch`, shows each build: what changed, how long it took, the new package id, what each validator answered, and dpm's output when the build failed. A failed build uploads nothing.

A participant never replaces a package of the same name and version, so the first change to a model that is on the network is refused until the version changes. Watch mode says so and offers the next patch version: the button on the **Watch** tab, or

```sh
sandtable deploy watch bump ./daml/my-example-0.1.0.dar
```

writes `version: 0.1.1` into `daml.yaml`, and watch mode builds and uploads that version. It never changes the version by itself. The DAR keeps its file name, so the spec stays as it is while you work; before you publish, rename the DAR after its version, point `seed.dars` at it, and record its sha256. Every version you upload stays on the network's validators. A new version must also be a valid upgrade of the earlier one: keep its templates and choices compatible, or start a new network.

Only you turn watch mode on: an agent connected to Sandtable can read what it does, but not start it, since it runs a build tool on your machine. It stays on until you turn it off or Sandtable stops.

## Check it

`sandtable check` checks an example without starting anything:

```sh
sandtable check .
```

It reports every problem with its path: the spec's own rules, files the spec names that do not exist (DARs, a UI folder without `index.html`, the guide), a DAR whose sha256 is not the one its entry gives, and app users that are not seeded on one of the app's validators. Files named by URL are downloaded and checked against their sha256 first, so `check` also tells you that what you published is what the spec says. It exits with 0 when there is none. It also warns about a `sandtable:` link in the guide that leads nowhere, which does not stop the example from opening.

## Develop the UI

Open the example with `sandtable open`, then run your own dev server and have it forward `/sandtable` to the app's address that Sandtable printed. The page keeps using relative paths. With Vite:

```js
// vite.config.js
export default {
  server: { proxy: { "/sandtable": { target: "http://127.0.0.1:<the app's port>", changeOrigin: true, ws: true } } },
};
```

If your UI has a build step, name its output folder in `apps[].ui.dir`, such as `ui/dist`, and commit the built files.

To reach a validator from a backend or a script instead, use the connection contract: see [Connect your app](connect.md).

## Publish it as a git repository

Push the example to a repository of its own, with `sandtable.json` at its root, the DAR and the built UI committed, and the DAR's sha256 in the README. People open it by its URL:

```sh
sandtable open https://github.com/you/my-example
```

Sandtable clones it with their git, `git clone --depth 1` without submodules, into their Sandtable home, `~/Sandtable/examples/my-example`, and opens it from there. Before anything runs, it shows them what the example brings, its validators, DARs, apps, users, and guide, and asks them to approve it.

- **Tag your releases.** `#<tag>` at the end of the URL opens that tag, in a folder of its own: `sandtable open https://github.com/you/my-example#v1.0.0`. `#<branch>` opens a branch. Without one, the default branch.
- **Updates are theirs to take.** Opening the same URL again uses the clone as it is. `--update` pulls what is new, fast-forward only, and since any change to a file the example names changes its fingerprint, they review and approve it again.
- **Keep submodules out of it.** They are not cloned: commit what the example needs.
- **A private repository** opens for people whose git can reach it on its own, with a credential helper or an ssh key. Sandtable's git never asks at the terminal.

## Publish it as one spec URL

An example can also be a single `sandtable.json` on the web, with every file it brings named by URL and its sha256. Nothing else of yours needs to be hosted with it, and people open it the same way:

```sh
sandtable open https://example.com/my-example/sandtable.json
```

Name each file by URL:

```json
"seed": {
  "dars": [{ "url": "https://example.com/my-example/my-example-0.1.0.dar", "sha256": "fa677aaf…", "on": ["bank-a", "bank-b"] }]
},
"apps": [
  {
    "id": "my-example",
    "ui": { "archive": { "url": "https://example.com/my-example/ui.zip", "sha256": "0c1e…" } },
    "on": ["bank-a", "bank-b"],
    "users": ["alice-app", "bob-app"]
  }
],
"guide": { "url": "https://example.com/my-example/GUIDE.md", "sha256": "77d2…" }
```

| Field | Holds |
| --- | --- |
| `seed.dars[].url` and `sha256` | Instead of `path`: where to fetch the DAR, and its sha256 |
| `apps[].ui.archive` | Instead of `dir`: a zip archive of the UI's files, with `index.html` at its root |
| `guide` | `{ "url", "sha256" }` instead of a path |

Make the archive from inside the UI folder, so `index.html` is at its root, and take each sha256:

```sh
(cd ui && zip -r ../ui.zip .)
shasum -a 256 daml/my-example-0.1.0.dar ui.zip GUIDE.md
```

- **URLs are https.** `http://` is taken only on `127.0.0.1`, `localhost`, and `[::1]`, so you can try the spec against a server on your own machine first, such as `python3 -m http.server`, before you upload it. A URL never carries a user name or password.
- **Every file is checked.** Sandtable fetches each one, checks it against its sha256 before it is used, and keeps it by checksum. One that does not match stops `sandtable open` and names both checksums. So a new build is a new sha256 in the spec, and people who open it again with `--update` review it again.
- **Archives are unpacked safely.** Only files and folders, nothing outside the archive, at most 5,000 entries and 256 MiB. An archive with a symbolic link, or a name in it twice, is refused whole.
- **Run `sandtable check`** on the spec before you publish it: it downloads every file it names and checks each sha256.

The spec, the DAR, the archive, and the guide can each be anywhere: a release of your repository, a bucket, or your own site.
