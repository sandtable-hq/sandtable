# features/deploy

Puts code and data on a running network: upload DARs, allocate parties, create users, submit commands, and rebuild a seed DAR from its Daml sources as they change (watch mode). What you make here is not written into the spec. It is shown as not in the spec, with one action that adds it (PLAN.md sections 7.6 and 18, M2, and A4 for watch mode).

## Control API

Every route is under `/api/deploy` and declared once in `shared/routes.ts`. Request bodies are flat JSON, validated by the schemas in `shared/requests.ts`.

| Route | What it does |
| --- | --- |
| `GET /api/deploy/dars` | DARs Sandtable knows, from its store and the spec, with one cell per validator: on the node or not, in the spec or not |
| `POST /api/deploy/dars` | Uploads one DAR to one or more validators, vets its packages by default, and keeps the bytes by checksum |
| `GET /api/deploy/dars/:sha256/types` | The main package's templates, interfaces, choices, and the data types they use, read from a DAR Sandtable stored or the spec names |
| `GET /api/deploy/packages/:packageId/types` | The same for one package, from whichever of those DARs holds it |
| `GET /api/deploy/units/:unit/packages` | Packages a unit lists, with names and versions where the node reports them |
| `GET /api/deploy/parties` | Local parties of every validator |
| `POST /api/deploy/parties` | Allocates a party with its alias as the hint and lets `ledger-api-user` act as it |
| `GET /api/deploy/users` | Users of every validator, with rights |
| `POST /api/deploy/users` | Creates a user with act-as and read-as rights, or grants the missing ones to a user that exists |
| `POST /api/deploy/submit` | Submits one create or exercise command and waits for the transaction |
| `POST /api/deploy/adopt` | Adds a party, user, or DAR to the spec's seed, or previews the change with `preview` |
| `GET /api/deploy/watch` | Watch mode: on or off, dpm, each seed DAR with its Daml project, and the last builds. Any agent may read it |
| `POST /api/deploy/watch/start`, `.../stop` | Turns watch mode on or off. Session only |
| `POST /api/deploy/watch/build` | Builds now: `{ dar }`, or every watched project. Session only |
| `POST /api/deploy/watch/bump` | Writes the next patch version into a project's `daml.yaml`: `{ dar, from }`. Session only |

Lists are read from each validator separately. A validator that cannot be read is reported as unknown with the reason, never as one with nothing on it.

Events, published after a change: `deploy/dars`, `deploy/parties`, `deploy/users`, `deploy/submissions`, and `deploy/watch`, which carries watch mode's whole status each time it changes. The screen refetches on them, so a change made from the CLI shows up in an open browser. It also refetches its users on the permissions feature's `permissions/users` topic, named by string (`web/events.ts`), so a user created, changed, or deleted there shows up here.

## CLI

`shared/cli.ts` describes the commands, with a kind for every argument (model `CLI_ARGUMENT_KINDS`): lists are one comma-separated value, flags are given alone (`--preview`) or as `--vetAllPackages=false`, `arguments` is JSON, and the DAR's path is made absolute against the directory the CLI runs in. Text arguments, such as a command id, are sent as given, never read as JSON. The CLI decides how arguments are spelled. With the first required argument positional and the rest as flags:

```sh
sandtable deploy dar .daml/dist/app-1.0.0.dar --on bank-a,bank-b
sandtable deploy dars
sandtable deploy packages bank-a
sandtable party add alice --on bank-a
sandtable party list
sandtable user add alice-app --on bank-a --actAs alice
sandtable submit create --on bank-a --actAs alice --templateId '#app:Main:Iou' --arguments '{"owner": "alice::1220…"}'
sandtable submit exercise --on bank-a --actAs alice --templateId '#app:Main:Iou' --contractId 00ab… --choice Archive
sandtable spec add party --id alice --on bank-a --preview
sandtable deploy watch start
sandtable deploy watch
sandtable deploy watch bump ./daml/app-1.0.0.dar --from 1.0.0
```

## Screen

`/deploy` has five tabs. Every action states what it changes above its button, before it runs. On the first three, the page header's primary button opens the tab's form in a dialog: Upload DAR, Allocate party, Create user.

- **DARs.** Choose or drop a file, choose validators, and upload. The list has one column per validator, with whether the node has the DAR and whether the spec lists it there. The result shows the checksum, the main package, the packages each node added, and how many of them each participant has vetted on each synchronizer.
- **Parties** and **Users.** Allocate and create, and see each validator's list.
- **Submit.** Template id, choice and contract id for an exercise, JSON arguments checked as you type, act-as and read-as parties by alias or id, the user, and the command id. The package can be picked from what the validator lists. When Sandtable has the package's DAR, its templates, interfaces, and choices can be picked too, and the arguments are filled in as a form generated from their types, with the JSON editor one switch away. A created contract has a button that fills the form to exercise a choice on it.

- **Watch.** Turn watch mode on or off, after a statement of what runs on this machine and what it changes. Each seed DAR with its Daml project, sources, validators, and the package on disk. The last builds, followed live from the `deploy/watch` topic: trigger, time, duration, outcome, the new main package with a link to the topology screen's vetting view filtered to it, each validator's answer, a refusal explained once with the version bump behind a confirmation, what the nodes said, and dpm's output when a build failed.

Rows not in the spec have an "Add to spec" button. It shows the exact `adopt-*` changes before writing them.

## How it works

**DAR bytes.** The control API is JSON, so the browser sends a DAR as base64, up to 32 MB before encoding. The CLI sends a path instead, made absolute against the directory it runs in, and the daemon reads the file on its own host. A relative path another client sends resolves against the spec's directory. Either way the bytes are written to `.sandtable/<network>/dars/<sha256>.dar`, with what is known about each DAR in `index.json` next to them. Uploads do not read inside a DAR: only the command form does, below.

**Main package.** The Ledger API's upload answers with nothing, so the main package is worked out from what the nodes list after the upload: a package whose name and version match the file name, as dpm names its output, or else the one package an upload added. The lock's record, from the network service (`ctx.network.lock()`), is used for DARs from the spec; a lock it cannot read is a note, and checksums then come from the files. When none applies, the main package is shown as unknown.

**Upload steps.** On each validator: list the packages, upload, list again, then read vetting for this participant. Uploading the same DAR again is safe.

**Parties.** The hint is the alias. A party is in the spec when the spec places its alias on its validator and state recorded that party for it, or, before the seed has recorded one, when its hint is the alias. That is the party the seed's probe would find. Allocating again finds the existing party by its hint. A validator's own operator party is never offered for the spec.

**Submission.** The command is signed as `ledger-api-user` unless a user is given. Aliases resolve on the chosen validator. The node's rejection is returned as the outcome, with its code and message. A node that cannot be reached gives an uncertain outcome, and the command id is kept so that sending again returns the earlier outcome instead of running twice.

**Forms from DAR types.** The types routes read DARs Sandtable already has, those in its store and those the spec's seed names, with `packages/dar`. Nothing is asked of a node. The Daml-LF `.proto` files come from the stack's proto cache, `.sandtable/cache/protos/<stack id>`, which the daemon fills from the stack's canton image the first time it uses the Admin API. Until it has, and whenever a DAR's file cannot be read or no longer matches its checksum, the answer is `unknown` with the reason. A package that no readable DAR holds is `not-found`, and the form falls back to typed ids and JSON. Read DARs are kept in memory by checksum, eight at a time. The answer holds the package's templates (fields, signatories, observers, key, choices), its interfaces, the interfaces its templates implement from other packages, and every data type those reach, across the DAR's packages.

From these, `shared/daml-forms.ts` builds a form description: one node per value, with type parameters substituted where a generic type is applied. A type that contains itself, such as the token standard's `AnyValue`, stops at a field edited as JSON, as does a type the DAR does not define. `shared/daml-json.ts` converts between the form's values and the JSON Ledger API's encoding of Daml values:

| Daml | JSON |
| --- | --- |
| `()` | `{}` |
| `Bool` | `true`, `false` |
| `Int` | a string, within 64 bits. Numbers are accepted when read |
| `Numeric n`, `Decimal` | a string, at most `n` decimal places and 38 digits |
| `Text`, `Party`, `ContractId` | a string. Party ids are written in full: aliases are not resolved inside arguments |
| `Time` | `"2023-04-06T04:30:23.123456Z"`, in UTC |
| `Date` | `"2023-04-06"` |
| Record | an object with every field. An empty `Optional` field is `null` |
| Variant | `{ "tag": constructor, "value": argument }` |
| Enum | the constructor's name |
| `[a]` | an array |
| `Optional a` | `null` or the value. `Optional (Optional a)`: `[]` for `Some None`, `[x]` for `Some (Some x)` |
| `TextMap a` | an object |
| `Map k v` | an array of `[key, value]` pairs |

All but the last row are stated on docs.canton.network: the Daml-LF reference's JSON encoding table, and the JavaScript codegen's type table for nested optionals and numbers as strings. `Map` is not: it follows the HTTP JSON API's encoding, which the Scan API documentation says the JSON Ledger API's is identical to apart from numeric notation and trailing nulls in answers. The ledger suite is where to confirm it against a node.

**Adding to the spec.** The handler turns the object into `adopt-party`, `adopt-user`, or `adopt-dar` changes and calls `ctx.network.change`, which writes the spec and returns the plan for the new revision. A user brings the parties its rights and its primary party name, and its primary party, as an alias, when the spec can hold it. A DAR is recorded under its source path when the CLI uploaded it from inside the project, and under the stored copy otherwise. The stored copy is under `.sandtable/`, which is not committed, and the summary says so.

**Watch mode** (`server/watch.ts`, PLAN.md section 18, A4). A service on the module's `services` hook, off until the person's own session turns it on: it runs a build tool on the machine, so its start, stop, build, and bump routes are `session`, and agents only read its status. It is off again after a daemon restart, and the daemon's stop ends it and waits for a running dpm.

- *Finding the project* (`watch-project.ts`). For each seed DAR given by a path, the project is the nearest folder at or above the DAR, inside the spec's folder, whose `daml.yaml` names the DAR's main package. The main package comes from the DAR's manifest: damlc names it `<name>-<version>`, and its archive `<name>-<version>-<package id>.dalf`, read with `packages/dar`'s zip reader and manifest parser, so no protos are needed. Before a first build, the file name says it, as dpm names its output. `daml.yaml` is read for its top-level `name`, `version`, `sdk-version`, and `source` only.
- *Watching* (`watch-files.ts`). `node:fs.watch`, recursive, on the project's folder. A change counts when it is `daml.yaml` or a `.daml` file in the source folder; hidden paths (dpm's `.daml/`, editors' files), `node_modules`, nested Daml projects such as a test package, and the DAR are ignored. Changes are debounced, 300 ms.
- *Building* (`watch-runner.ts`). dpm from the daemon's `PATH`, else `~/.dpm/bin/dpm`, with a clear message when neither has it. `dpm build -o <state folder>/watch/<hash>.dar` in the project's folder, stopped after 10 minutes or when watch mode stops. One build at a time; a change during a build makes one more. A failed build uploads nothing; a good one replaces the DAR the spec names in one rename, so the spec stays as it is.
- *Uploading.* Through `uploadDar`, to the validators the current spec's entries for that path name, with the main package read from the DAR (basis `dar`): the DAR keeps the spec's file name, which may name an earlier version.
- *Refusals.* A participant refuses a changed package with a name and version it has: `KNOWN_DAR_VERSION` per the smart contract upgrade guide, `KNOWN_PACKAGE_VERSION` per the error code reference, both on docs.canton.network. Either is explained, and the next patch version is offered; `bump` writes it into `daml.yaml` only on request, after checking the file still says the version the person saw. `NOT_VALID_UPGRADE_PACKAGE` is explained without an offer. **To check live** (`e2e/deploy/watch.qual.ts`, not run yet): which code the stack's participant answers through the JSON Ledger API, and that a refused upload leaves nothing behind.
- *History.* The last 20 builds, in memory: trigger, duration, outcome, summary, dpm's output on failure, the DAR's checksum and main package, each validator's answer, and the bump offer.

**Paths.** The model's `ServerContext` does not say where the spec or the state directory is. Until it does, the module takes the daemon's working directory as the spec's directory and `.sandtable/<network>` under it as the state directory. `createDeployModule({ paths })` overrides both.

## Code

```
shared/   routes, request schemas, response types, CLI commands, base64, the screens' pure logic (view.ts),
          forms from DAR types (daml-forms.ts, daml-json.ts, dar-types.ts), and watch mode's shapes and
          words (watch.ts, watch-view.ts)
server/   the ServerModule, one file per area, the DAR store, the types routes (dar-types.ts), watch mode
          (watch.ts, watch-project.ts, watch-files.ts, watch-runner.ts), and fakes for the tests (testing.ts,
          watch-testing.ts)
web/      the WebModule and the screen, one component per tab, and the generated form (GeneratedForm.tsx)
```

The screens' logic is in `shared/view.ts` rather than `web/`, so its tests typecheck and run under Node: the web app's TypeScript configuration has no Node types for test files in `features/*/web`.

## Tests

```sh
node --test features/deploy/**/*.test.ts
```

Handlers run against a fake `ServerContext` and fake node access. The forms and the types routes are tested against two DARs from the stack's images, committed unmodified in `fixtures/<stack>/dars`. Watch mode is tested with dpm, the folder watcher, and the timers faked, against copies of `samples/hello/daml`. One test runs the real dpm on such a copy when dpm is installed, and is skipped otherwise. The qualification suite in `e2e/deploy/deploy.qual.ts` runs against a live daemon and network, and its header says how. `e2e/deploy/watch.qual.ts` checks watch mode live on a running copy of the hello sample: that every validator refuses a changed package with an unchanged version as one it knows, which code it answers with, and that the next patch version is then taken.
