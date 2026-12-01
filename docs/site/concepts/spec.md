# The spec

`sandtable.json` describes a network: which nodes exist, how they run, and what to seed them with. You write it, by hand or through the UI and the CLI, and commit it with your code. The daemon never acts on it by itself: you ask for a plan, and approve what the plan would interrupt or delete.

## An example

```json
{
  "apiVersion": "sandtable/v1",
  "name": "demo",
  "stack": "<a stack id from stacks/>",
  "runtime": { "layout": "shared", "portBase": 20000 },
  "units": [
    { "id": "global", "kind": "sv" },
    { "id": "bank-a", "kind": "validator" },
    { "id": "bank-b", "kind": "validator" }
  ],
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
- `units` are the nodes: one SV and your validators. See [Units](units.md).
- `runtime` and `seed` can be left out. See [Seed](seed.md).
- An example also declares `apps`, the UIs Sandtable serves for it, and `guide`, its walkthrough. Both can be left out. See [Open an example](../apps/open.md).

[sandtable.json fields](../reference/spec-fields.md) lists every field, generated from the schema.

## Three files

Sandtable keeps what you want apart from what it resolved and what happened.

| File | Written by | Commit it | Holds |
| --- | --- | --- | --- |
| `sandtable.json`, the spec | You, by hand or through the UI and CLI | Yes | What exists: units, settings, seed |
| `sandtable.lock.json`, the lock | Sandtable | Yes | What it resolved: the stack manifest's checksum, each unit's port block, each seed DAR's checksum and main package, and each app's port |
| `.sandtable/<network>/`, the state | Sandtable | No | The network's instance, each unit's run intent, identities, onboarding secrets, seed results, plans, and a journal of every step |

Sandtable writes a `.gitignore` into `.sandtable/`, so nothing in it is committed. Some of it is secret.

## Rules Sandtable checks

Every change, from any source, is checked before it is written. A spec with problems is refused, and every problem is reported at once with its path, such as `units.2.id`.

- **Names.** A network name is 1 to 16 lowercase letters, digits, or hyphens, starting with a letter. A unit id is the same, up to 20 characters. Together they become container names, which must fit in a 63-character host name.
- **Exactly one `sv` unit.** A validator's `connects` names it.
- **Validator ids.** A validator cannot take a name upstream gives its own nodes: `sv`, `app-provider`, `app-user`, `sequencer`, `mediator`, `app-sequencer`, `app-mediator`, or `participant`. Two validators cannot differ only by hyphens, such as `bank-a` and `banka`, because they would get the same party hint.
- **Ports.** `runtime.portBase` is a multiple of 100, at least 10000, and every unit's block of 100 ports stays below 49152, where the operating system's ephemeral ports start. When the spec has apps, their gateways take one more block.
- **Parties.** Each alias is declared once, on a validator of this spec.
- **Users.** A user id is declared once per validator. It cannot be `ledger-api-user` or `st-reader`, Sandtable's own users. Party rights and the primary party name aliases hosted on the user's own validator.
- **DARs** go to validators of this spec.
- **Apps.** An app id is unique, with the rule of a unit id. An app's `on` names validators of this spec, and each of its `users` is seeded on one of them. Its `ui.dir`, and the `guide`, are paths inside the spec's folder.
- **Nothing else.** A field the schema does not name is an error.

## Revisions

A spec revision is a hash of the spec's content. The daemon records the revision a network was last brought to, and every plan and approval names the revision it was made for.

- **An approval applies to one revision.** If `sandtable.json` changes after a plan is made, approving it fails with `stale-revision`. Make a new plan.
- **A change from the UI or CLI names the revision it was made against.** If the file changed in between, the change is refused rather than applied on top of something you have not seen.
- **A new plan replaces one that waits.** A plan that has not started a disruptive or destructive step is replaced, and the new plan carries every change that has not run.

## Editing by hand

A hand edit does nothing by itself, so saving a half-finished file or pulling a branch starts nothing. When you are ready:

```sh
npx sandtable plan --root my-net
```

The daemon reads the file, makes a plan, and starts the safe steps. The rest wait for your approval. In the UI, the Network screen notices when the spec is ahead of the network and offers the same.

## What is not in the spec

- **Run intent.** Whether a unit should be running, parked, or offline is kept in state, not in the spec. See [Run intent and status](intents.md).
- **Objects you make in the UI or CLI.** A party, user, or DAR you add from the Deploy or Permissions screens is not written into the spec behind your back. It shows as "not in spec", with an action that adds it. See [Seed](seed.md#adding-what-you-made-to-the-spec).
- **Identities.** Party ids, participant ids, and keys differ on every network. The seed records them in state, and `sandtable env` prints them.
