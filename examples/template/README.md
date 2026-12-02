# Example template

The starting point for a Sandtable example: a repository that someone opens with one command to get a network, your Daml model on it, your UI connected to it, and a guide through what happens. Copy this folder into a repository of your own and change it.

What it does as it is: alice on bank-a sends bob on bank-b a note, and bob acknowledges it. See [GUIDE.md](GUIDE.md). The hello example in `../hello` is a fuller one built from it.

## What is in it

| Path | Holds |
| --- | --- |
| `sandtable.json` | The network and what the example brings: an SV and two validators, two parties, a ledger user for each, the DAR, the app, and the guide |
| `daml/daml.yaml`, `daml/src/Main.daml` | The Daml model: one `Note` template |
| `daml/my-example-0.1.0.dar` | The built model. Commit it, so the example opens without Daml tools |
| `ui/index.html`, `ui/app.js`, `ui/style.css` | The app: static files, no build step, no dependencies |
| `ui/sandtable.js` | The client module: connects the app to the ledger through Sandtable. Keep it as it is |
| `ui/wallet.js` | Optional: a client for Sandtable's CIP-103 wallet, for a UI that acts through a wallet as a dApp does. Delete it if you do not use it; keep it as it is if you do |
| `GUIDE.md` | The walkthrough |

## The spec

`sandtable.json` is an ordinary Sandtable spec with two more fields:

```json
"apps": [
  { "id": "my-example", "title": "My example", "ui": { "dir": "ui" }, "on": ["bank-a", "bank-b"], "users": ["alice-app", "bob-app"] }
],
"guide": "GUIDE.md"
```

- `apps[].ui.dir` is the folder Sandtable serves, relative to `sandtable.json`. It holds `index.html`.
- `apps[].on` names the validators whose JSON Ledger API the app reaches.
- `apps[].users` names the ledger users the app may act as. Each one is seeded, under `seed.users`, on one of those validators, with the rights the app needs.
- `guide` is the walkthrough, relative to `sandtable.json`.

Sandtable serves each app on its own address. The page reads `/sandtable/app.json`, which lists the validators, the parties by alias with their ids, and the users with their rights, and calls `/sandtable/ledger/<validator>/<user>/...`, which Sandtable forwards to that validator's JSON Ledger API with a token for that user. The page never holds a token or an address.

## Make it yours

1. **Name it.** In `sandtable.json`, set `name` (the network's name, up to 16 lowercase letters, digits, or hyphens) and the app's `id` and `title`. Pick a `runtime.portBase` that no other network of yours uses at the same time.
2. **Write the model.** Rename the package in `daml/daml.yaml` and replace `daml/src/Main.daml`.
3. **Build the DAR**, in `daml/`:

   ```sh
   dpm build -o <name>-<version>.dar
   ```

   Point `seed.dars` in `sandtable.json` at it, and record its sha256 in your README: `shasum -a 256 daml/<name>-<version>.dar`. Set `sdk-version` in `daml.yaml` to a Daml SDK you have installed: `dpm version` lists them.
4. **Declare the parties and users** your app needs under `seed`, and list the users under the app's `users`.
5. **Write the UI.** Change `ui/app.js`, `ui/index.html`, and `ui/style.css`, and the template ids at the top of `app.js`: `#<package name>:<module>:<template>`.
6. **Write the guide.** One `##` section per step: what to do in the app, then links to what to look at in Sandtable. A link to `sandtable:/ledger/units/<validator>/updates/latest?since=step` shows the transaction the step made, `sandtable:/ledger/units/<validator>/parties/<alias>/contracts?template=<Module:Template>` the contracts, and `sandtable:app/<app id>` opens your app. Sandtable shows the guide in a panel beside its screens.
7. **Check it**, without starting anything:

   ```sh
   sandtable check .
   ```

   It reports every problem with its path: the spec, the files it names (DARs, the UI folder with `index.html`, the guide), and app users that are not seeded on one of the app's validators. It also warns about a `sandtable:` link in the guide that leads nowhere.
8. **Open it**: `sandtable open .`

## The DAR

| | |
| --- | --- |
| File | `daml/my-example-0.1.0.dar` |
| Package | `my-example` 0.1.0, main package id `504da8f5753acd42e9c5026bfa1cb2e4c6d285dfbf257866742c68903d7cbbfb` |
| Built with | dpm, Daml SDK 3.4.11 |
| Size | 361,822 bytes |
| sha256 | `fa677aaf9aafce5349cf3044f3f96697754e81bc12ab22befe91ad38c8db1b60` |

Keep a table like this one in your README, so people can check the DAR they open is the one you built. Whether the stack's Canton accepts a DAR built with this SDK is checked on a running network.

## The client module

`ui/sandtable.js` is one ES module with no dependencies. Load it from a `<script type="module">`:

```js
import { connect } from "./sandtable.js";

const sandtable = await connect(); // reads /sandtable/app.json
const alice = sandtable.as("alice-app"); // acts as that user, on its validator

await alice.ledgerEnd(); // the validator's ledger end, an offset
await alice.activeContracts({ templateIds: ["#my-example:Main:Note"] });
const { contractId } = await alice.create("#my-example:Main:Note", { sender: alice.party, receiver: sandtable.party("bob"), text: "Hi" });
await sandtable.as("bob-app").exercise("#my-example:Main:Note", contractId, "Acknowledge");
```

| Call | Does |
| --- | --- |
| `connect()` | Reads `/sandtable/app.json`. Fails with a message that says what to do when the page is not served by Sandtable, the example is not approved yet, or Sandtable is not running |
| `sandtable.app`, `.network`, `.units`, `.users` | What `app.json` says |
| `sandtable.party(alias)` | The party id of an alias. `sandtable.alias(id)` goes back |
| `sandtable.as(user)` | A ledger client acting as a declared user, on its validator. `sandtable.as(user, unit)` when more than one of the app's validators seeds it |
| `client.party`, `.actAs`, `.readAs` | The user's primary party, and the parties it may act and read as, as ids |
| `client.ledgerEnd()` | The validator's ledger end |
| `client.activeContracts({ templateIds, parties })` | Every active contract the user's parties are stakeholders of, at the ledger end, optionally of some templates only |
| `client.create(templateId, arguments)` | Creates a contract as the user's primary party. Answers `{ contractId, updateId, offset, transaction }` |
| `client.exercise(templateId, contractId, choice, argument)` | Exercises a choice. Answers `{ exerciseResult, updateId, offset, transaction }` |
| `client.submit(commands)` | Several commands in one transaction |
| `client.get(path)`, `.post(path, body)`, `.request(method, path, body)` | Any other JSON Ledger API call, such as `/v2/users/alice-app/rights` |

A failed call throws a `SandtableError` with the HTTP `status`, the upstream `code`, such as `CONTRACT_NOT_FOUND`, and a message that says what to do. Its shapes are the JSON Ledger API's (v2), as Sandtable itself sends and reads them.

## Develop the UI with a dev server

Open the example with `sandtable open`, then run your own dev server and have it forward `/sandtable` to the app's address that Sandtable printed. With Vite:

```js
// vite.config.js
export default {
  server: { proxy: { "/sandtable": { target: "http://127.0.0.1:<the app's port>", changeOrigin: true, ws: true } } },
};
```

Build your UI into a folder and name that folder in `apps[].ui.dir`, such as `ui/dist`, and commit the built files: people open the example without building it.

## Publish it

Push the folder to a repository of its own, with the DAR and the built UI committed. People open it by its URL, and a tag opens that release:

```sh
sandtable open https://github.com/you/my-example
sandtable open https://github.com/you/my-example#v0.1.0
```

Sandtable clones it with their git into their Sandtable home and shows them what it brings before anything runs. To publish it as a single `sandtable.json` instead, with the DAR, the UI as a zip archive, and the guide named by URL with their sha256, see Sandtable's guide, Write an example.
