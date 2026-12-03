# The spec

`sandtable.json` describes a network: its one synchronizer, its validators, what to seed them with, and the apps it is composed of. You write it by hand or through the UI and the CLI, and you commit it with your code. The daemon acts on it only when you ask for a plan, and you approve whatever the plan would interrupt or delete.

## An example

```json
{
  "apiVersion": "sandtable/v2",
  "name": "demo",
  "stack": "<a stack id from stacks/>",
  "runtime": { "layout": "shared", "portBase": 20000 },
  "synchronizer": { "id": "global" },
  "validators": [{ "id": "bank-a" }, { "id": "bank-b" }],
  "seed": {
    "parties": [
      { "alias": "alice", "on": "bank-a" },
      { "alias": "bob", "on": "bank-b" }
    ],
    "users": [{ "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }],
    "dars": [{ "path": "./.daml/dist/app-1.0.0.dar", "on": ["bank-a", "bank-b"] }]
  }
}
```

- `stack` names the versions of Splice and Canton the network runs. Copy it from a preset in `presets/`, since the presets name the supported stack. See [Stacks](stacks.md).
- `synchronizer` is the SV, and `validators` are your validators. See [Units](units.md).
- `apps` lists the app specs the network is composed of, and this example has none. See [A network composed of apps](#a-network-composed-of-apps).
- `runtime`, `apps`, `validators`, and `seed` can be left out. See [Seed](seed.md).

[sandtable.json fields](../reference/spec-fields.md) lists every field, generated from the schema.

> **Note** Sandtable no longer reads a `sandtable.json` at `sandtable/v1`, the form used before apps. Instead, `sandtable check` and `sandtable start` print the same network as `sandtable/v2` so that you can write it over the file. In that conversion the `sv` unit becomes `synchronizer`, the other units become `validators`, and the seed stays as it is.

## Three files

Sandtable keeps what you want, what it resolved, and what happened in three separate files.

| File | Written by | Commit it | Holds |
| --- | --- | --- | --- |
| `sandtable.json`, the spec, and the app specs it lists | You, by hand or through the UI and CLI | Yes | What exists: the synchronizer, validators, apps, settings, seed |
| `sandtable.lock.json`, the lock | Sandtable | Yes | What it resolved: the stack manifest's checksum, each unit's port block, each seed DAR's checksum and main package, and for a v2 network each app spec's source and sha256 |
| `.sandtable/<network>/`, the state | Sandtable | No | The network's instance, each unit's run intent, identities, onboarding secrets, seed results, plans, and a journal of every step |

Sandtable writes a `.gitignore` into `.sandtable/`, so nothing in it is committed. Some of it is secret.

## Rules Sandtable checks

Sandtable checks every change, from any source, before it writes it. It refuses a spec with problems and reports all of the problems at once, each with its file and path, such as `sandtable.json validators.1.id`. `sandtable check <folder>` runs the same checks without a daemon. It also checks that every DAR the spec names is there and has the sha256 its entry gives. `sandtable start` runs the checks before it starts anything.

- **Names.** A network name is 1 to 16 lowercase letters, digits, or hyphens, starting with a letter. A unit id follows the same rule, with up to 20 characters. The two together become container names, which must fit in a 63-character host name.
- **One synchronizer.** `synchronizer` names the SV, and every validator links to it.
- **Validator ids.** A validator cannot take a name upstream gives its own nodes: `sv`, `app-provider`, `app-user`, `sequencer`, `mediator`, `app-sequencer`, `app-mediator`, or `participant`. Two validators cannot differ only by hyphens, such as `bank-a` and `banka`, because they would get the same party hint.
- **Ports.** `runtime.portBase` is a multiple of 100 and at least 10000. Every unit's block of 100 ports stays below 49152, where the operating system's ephemeral ports start.
- **Parties.** Each alias is declared once, on a validator of the file that declares it.
- **Users.** A user id is declared once per validator. It cannot be `ledger-api-user` or `st-reader`, which are Sandtable's own users. Party rights and the primary party name aliases that are hosted on the user's own validator.
- **DARs** go to validators of the file that names them. A DAR named by URL carries its sha256.
- **Nothing else.** A field the schema does not name is an error.

## A network composed of apps

An app is a named part of the network, made up of the validators that run it and the parties, users, and DARs it declares on them. Each app is described in an app spec, `sandtable.app.json`, which is kept with the app, usually in its own repository. The network's `sandtable.json` names the one synchronizer, lists the app specs, and declares the validators that belong to no app, such as one for the people who use the apps. You still run each app's UI and backend yourself, and connect them from the [Connect screen](../apps/connect.md).

```json
{
  "apiVersion": "sandtable/v2",
  "name": "tokens",
  "stack": "<a stack id from stacks/>",
  "synchronizer": { "id": "global" },
  "apps": [
    { "path": "../registry/sandtable.app.json" },
    { "url": "https://example.com/dex/sandtable.app.json", "sha256": "<its sha256>" }
  ],
  "validators": [{ "id": "wallet" }],
  "seed": {
    "parties": [{ "alias": "alice", "on": "wallet" }],
    "users": [{ "id": "alice", "on": "wallet", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }],
    "dars": [{ "path": "../registry/dist/registry-1.0.0.dar", "on": ["wallet"] }]
  }
}
```

The registry's own spec, at `../registry/sandtable.app.json`:

```json
{
  "apiVersion": "sandtable-app/v1",
  "app": "registry",
  "title": "Token registry",
  "synchronizer": "global",
  "validators": [{ "id": "registry" }],
  "seed": {
    "parties": [{ "alias": "registry-admin", "on": "registry" }],
    "users": [{ "id": "registry-admin", "on": "registry", "rights": [{ "actAs": "registry-admin" }], "primaryParty": "registry-admin" }],
    "dars": [{ "path": "./dist/registry-1.0.0.dar", "on": ["registry"] }]
  }
}
```

- **Where app specs come from.** A path is relative to `sandtable.json` and uses forward slashes. It may leave the folder with `..`, but it is never absolute. A URL carries the file's sha256. `sandtable start` and `sandtable check` download the file, check it, keep it by checksum in your Sandtable home, and put a copy in `.sandtable/_downloads/` for the daemon to read.
- **One synchronizer.** Every app spec names the network's synchronizer in its `synchronizer`. If one does not, the network does not start.
- **An app is the validators that run it.** A file seeds parties, users, and DARs only on its own validators, and a validator belongs to at most one app. The people who use an app are not part of it, so declare their validators and parties in `sandtable.json` or in another app.
- **Names are unique** across `sandtable.json` and every app spec, which covers app ids, validator ids, party aliases, and user ids. A clash is reported in the file that declares the name second, and the report names the file that declared it first. Within one file, a user id may still be seeded on several of its validators.
- **DARs.** A DAR's path in an app spec is relative to that app spec. When several files name the same DAR, or name it by two spellings of one path, it is uploaded once to every validator any of them names. An app spec named by URL names its DARs by URL, each with its sha256.
- **Problems name their file**, either `sandtable.json` or the app spec by its path or URL as `sandtable.json` writes it, followed by the path inside that file, such as `../registry/sandtable.app.json validators.0.id`.

Sandtable merges the files into one network. The rest of this page and the other screens see that network as one spec, so units, seed, and plans work the same way. The revision covers every file, so a change to an app spec is a change to the network, and it is planned and approved like any other change.

A change made from the UI or the CLI is written into the file that declares what it changes:

| Change | Written to |
| --- | --- |
| Adding a validator | `sandtable.json`, as a validator that belongs to no app |
| Removing a validator, or adding a party, user, or DAR on one | The file that declares that validator. A DAR for validators of several files goes into each, with its path relative to that file |
| Parking, taking offline, or stopping | No file: run intent is state |

Sandtable never writes an app spec named by URL. It refuses a change that would go into one, and the refusal tells you to change the app spec where it is published and give its new sha256 in `sandtable.json`. Removing an app's only validator is refused too, because an app needs one. Remove the app from `sandtable.json`'s `apps` instead.

[sandtable.json fields](../reference/spec-fields.md) and [App spec fields](../reference/app-spec-fields.md) list every field.

## Revisions

A spec revision is a hash of the spec's content. The daemon records the revision a network was last brought to, and every plan and approval names the revision it was made for.

- **An approval applies to one revision.** If `sandtable.json` changes after a plan is made, approving that plan fails with `stale-revision`, and you need to make a new one.
- **A change from the UI or CLI names the revision it was made against.** If the file changed in between, the change is refused rather than applied on top of something you have not seen.
- **A new plan replaces one that waits.** A plan that has not started a disruptive or destructive step is replaced, and the new plan carries every change that has not run.

## Editing by hand

A hand edit takes effect only when you ask for a plan, so saving a half-finished file or pulling a branch starts nothing. When you are ready, run:

```sh
sandtable plan --root my-net
```

The daemon reads the file, makes a plan, and starts the safe steps, while the rest wait for your approval. In the UI, the Network screen notices when the spec is ahead of the network and offers to do the same.

## What is not in the spec

- **Run intent.** Whether a unit should be running, parked, or offline is kept in state, not in the spec. See [Run intent and status](intents.md).
- **Objects you make in the UI or CLI.** A party, user, or DAR you add from the Deploy or Permissions screens stays out of the spec until you add it there yourself. It shows as "not in spec", with an action that adds it. See [Seed](seed.md#adding-what-you-made-to-the-spec).
- **Identities.** Party ids, participant ids, and keys differ on every network. The seed records them in state, and `sandtable env` prints them.
