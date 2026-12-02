# The spec

`sandtable.json` describes a network: its one synchronizer, its validators, what to seed them with, and the apps it is composed of. You write it, by hand or through the UI and the CLI, and commit it with your code. The daemon never acts on it by itself: you ask for a plan, and approve what the plan would interrupt or delete.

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

- `stack` names the versions of Splice and Canton the network runs. Copy it from a preset in `presets/`, which name the supported stack. See [Stacks](stacks.md).
- `synchronizer` is the SV, and `validators` are your validators. See [Units](units.md).
- `apps` lists the app specs the network is composed of, here none. See [A network composed of apps](#a-network-composed-of-apps).
- `runtime`, `apps`, `validators`, and `seed` can be left out. See [Seed](seed.md).

[sandtable.json fields](../reference/spec-fields.md) lists every field, generated from the schema.

> **Note** A `sandtable.json` at `sandtable/v1`, the form before apps, is no longer read. `sandtable check` and `sandtable start` print the same network as `sandtable/v2` for you to write over the file: the `sv` unit becomes `synchronizer`, the other units `validators`, and the seed stays as it is.

## Three files

Sandtable keeps what you want apart from what it resolved and what happened.

| File | Written by | Commit it | Holds |
| --- | --- | --- | --- |
| `sandtable.json`, the spec, and the app specs it lists | You, by hand or through the UI and CLI | Yes | What exists: the synchronizer, validators, apps, settings, seed |
| `sandtable.lock.json`, the lock | Sandtable | Yes | What it resolved: the stack manifest's checksum, each unit's port block, each seed DAR's checksum and main package, and for a v2 network each app spec's source and sha256 |
| `.sandtable/<network>/`, the state | Sandtable | No | The network's instance, each unit's run intent, identities, onboarding secrets, seed results, plans, and a journal of every step |

Sandtable writes a `.gitignore` into `.sandtable/`, so nothing in it is committed. Some of it is secret.

## Rules Sandtable checks

Every change, from any source, is checked before it is written. A spec with problems is refused, and every problem is reported at once with its file and path, such as `sandtable.json validators.1.id`. `sandtable check <folder>` runs the same checks without a daemon, and also checks that every DAR the spec names is there, with the sha256 its entry gives. `sandtable start` runs them before it starts anything.

- **Names.** A network name is 1 to 16 lowercase letters, digits, or hyphens, starting with a letter. A unit id is the same, up to 20 characters. Together they become container names, which must fit in a 63-character host name.
- **One synchronizer.** `synchronizer` names the SV, and every validator links to it.
- **Validator ids.** A validator cannot take a name upstream gives its own nodes: `sv`, `app-provider`, `app-user`, `sequencer`, `mediator`, `app-sequencer`, `app-mediator`, or `participant`. Two validators cannot differ only by hyphens, such as `bank-a` and `banka`, because they would get the same party hint.
- **Ports.** `runtime.portBase` is a multiple of 100, at least 10000, and every unit's block of 100 ports stays below 49152, where the operating system's ephemeral ports start.
- **Parties.** Each alias is declared once, on a validator of the file that declares it.
- **Users.** A user id is declared once per validator. It cannot be `ledger-api-user` or `st-reader`, Sandtable's own users. Party rights and the primary party name aliases hosted on the user's own validator.
- **DARs** go to validators of the file that names them. A DAR named by URL carries its sha256.
- **Nothing else.** A field the schema does not name is an error.

## A network composed of apps

An app is a named part of the network: the validators that run it, and the parties, users, and DARs it declares on them. Each app is described in an app spec, `sandtable.app.json`, kept with the app, usually in its own repository. The network's `sandtable.json` names the one synchronizer, lists the app specs, and declares the validators that belong to no app, such as one for the people who use the apps. You still run each app's UI and backend yourself, and connect them from the [Connect screen](../apps/connect.md).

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

- **Where app specs come from.** A path is relative to `sandtable.json`, with forward slashes, and may leave the folder with `..`, never absolute. A URL carries the file's sha256: `sandtable start` and `sandtable check` download it, check it, keep it by checksum in your Sandtable home, and put a copy in `.sandtable/_downloads/`, which is what the daemon reads.
- **One synchronizer.** Every app spec names the network's synchronizer in its `synchronizer`, or the network does not start. More synchronizers arrive with M4.
- **An app is the validators that run it.** A file seeds parties, users, and DARs only on its own validators, and a validator belongs to at most one app. The people who use an app are not part of it: declare their validators and parties in `sandtable.json`, or in another app.
- **Names are unique** across `sandtable.json` and every app spec: app ids, validator ids, party aliases, and user ids. A clash is reported in the file that declares the name second, naming the file that declared it first. Within one file, a user id may still be seeded on several of its validators.
- **DARs.** A DAR's path in an app spec is relative to that app spec. The same DAR named by several files, or by two spellings of one path, is uploaded once to every validator any of them names. An app spec named by URL names its DARs by URL, each with its sha256.
- **Problems name their file**: `sandtable.json`, or the app spec by its path or URL as `sandtable.json` writes it, then the path inside it, such as `../registry/sandtable.app.json validators.0.id`.

Sandtable merges the files into one network, which the rest of this page and the other screens see as one spec: units, seed, and plans work the same. The revision covers every file, so a change to an app spec is a change of the network, planned and approved like any other.

A change made from the UI or the CLI is written into the file that declares what it changes:

| Change | Written to |
| --- | --- |
| Adding a validator | `sandtable.json`, as a validator that belongs to no app |
| Removing a validator, or adding a party, user, or DAR on one | The file that declares that validator. A DAR for validators of several files goes into each, with its path relative to that file |
| Parking, taking offline, or stopping | No file: run intent is state |

An app spec named by URL is never written: a change it would take is refused, and says to change the app spec where it is published and give its new sha256 in `sandtable.json`. Removing an app's only validator is refused too: an app needs one, so remove the app from `sandtable.json`'s `apps` instead.

[sandtable.json fields](../reference/spec-fields.md) and [App spec fields](../reference/app-spec-fields.md) list every field.

## Revisions

A spec revision is a hash of the spec's content. The daemon records the revision a network was last brought to, and every plan and approval names the revision it was made for.

- **An approval applies to one revision.** If `sandtable.json` changes after a plan is made, approving it fails with `stale-revision`. Make a new plan.
- **A change from the UI or CLI names the revision it was made against.** If the file changed in between, the change is refused rather than applied on top of something you have not seen.
- **A new plan replaces one that waits.** A plan that has not started a disruptive or destructive step is replaced, and the new plan carries every change that has not run.

## Editing by hand

A hand edit does nothing by itself, so saving a half-finished file or pulling a branch starts nothing. When you are ready:

```sh
sandtable plan --root my-net
```

The daemon reads the file, makes a plan, and starts the safe steps. The rest wait for your approval. In the UI, the Network screen notices when the spec is ahead of the network and offers the same.

## What is not in the spec

- **Run intent.** Whether a unit should be running, parked, or offline is kept in state, not in the spec. See [Run intent and status](intents.md).
- **Objects you make in the UI or CLI.** A party, user, or DAR you add from the Deploy or Permissions screens is not written into the spec behind your back. It shows as "not in spec", with an action that adds it. See [Seed](seed.md#adding-what-you-made-to-the-spec).
- **Identities.** Party ids, participant ids, and keys differ on every network. The seed records them in state, and `sandtable env` prints them.
