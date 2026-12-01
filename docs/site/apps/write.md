# Write an example

An example is a repository that someone opens with Sandtable to get a network, your Daml model on it, your UI connected to it, and a guide through what happens. You write it in your own repository, and nobody edits Sandtable to run it.

Start from the template in the Sandtable repository, `examples/template/`, and look at `examples/hello/` for a finished one.

> **Note** The spec's `apps` and `guide` fields, the app gateway that serves your UI, `sandtable check`, and `sandtable open` arrive with phase A2. The template, the client module, and the hello example are in the repository now.

## What an example holds

| Path | Holds |
| --- | --- |
| `sandtable.json` | The network, its [seed](../concepts/seed.md), the apps, and the guide |
| `daml/` | Your Daml package, `daml.yaml` and its sources, and the DAR built from them, committed |
| `ui/` | Your app as static files: `index.html` and whatever it loads |
| `ui/sandtable.js` | The client module that connects the app to the ledger. Copied from the template, unchanged |
| `GUIDE.md` | The walkthrough |
| `README.md` | What the example shows, and the DAR's checksum |

Copy `examples/template/` into a new repository to start. As it is, alice on bank-a sends bob on bank-b a note, and bob acknowledges it.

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

With `sandtable open`, from phase A2, Sandtable serves each app on its own address, `http://127.0.0.1:<port>/`, and on that address:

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

- Point `seed.dars` at the file, and record its sha256 in your README.
- `daml.yaml` names the Daml SDK you build with, `sdk-version`. `dpm version` lists the SDKs you have.
- A changed model has a new package id. Give it a new `version` in `daml.yaml` and the DAR a new name.
- Whether the stack's Canton accepts a DAR built with your SDK shows when the seed uploads it. Open the example once before you publish it.

The template's and the hello example's DARs are built with SDK 3.4.11.

## Check it

`sandtable check`, from phase A2, checks an example without starting anything:

```sh
sandtable check .
```

It reports every problem with its path: the spec's own rules, files the spec names that do not exist (DARs, a UI folder without `index.html`, the guide), and app users that are not seeded on one of the app's validators. It exits with 0 when there is none. It also warns about a `sandtable:` link in the guide that leads nowhere, which does not stop the example from opening.

## Develop the UI

Open the example with `sandtable open`, from phase A2, then run your own dev server and have it forward `/sandtable` to the app's address that Sandtable printed. The page keeps using relative paths. With Vite:

```js
// vite.config.js
export default {
  server: { proxy: { "/sandtable": { target: "http://127.0.0.1:<the app's port>", changeOrigin: true, ws: true } } },
};
```

If your UI has a build step, name its output folder in `apps[].ui.dir`, such as `ui/dist`, and commit the built files.

To reach a validator from a backend or a script instead, use the connection contract: see [Connect your app](connect.md).

## Publish it

Push the example to a repository of its own, with the DAR and the built UI committed, and the DAR's sha256 in the README. People clone it and open it:

```sh
git clone <your repository> my-example
sandtable open my-example
```

Before anything runs, `sandtable open`, from phase A2, shows them what the example brings, its validators, DARs, apps, users, and guide, and asks them to approve it. A change to any of those asks again. Opening an example straight from a git URL is planned for phase A4.
