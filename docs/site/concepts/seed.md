# Seed

The `seed` part of the spec says what the network holds once it runs: the parties, users, and DARs your application expects. Every plan that brings a unit up seeds it, so a fresh network from the same spec has the same parties, users, and packages, with new ids.

```json
"seed": {
  "parties": [{ "alias": "alice", "on": "bank-a" }],
  "users": [{ "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }],
  "dars": [{ "path": "./.daml/dist/app-1.0.0.dar", "on": ["bank-a", "bank-b"] }]
}
```

## Order

Units come up first. Then, on each validator, in three steps: its parties, then its users with their rights and primary parties, then its DARs, each vetted. Inside each step, entries run in the order you wrote them.

## Parties and aliases

You declare a party by its **alias**, the name you use in the spec, the UI, the CLI, and your application's settings. The ledger gives it an id such as `alice::1220fa1d…`, which differs on every network. Sandtable allocates the party with its alias as the hint, records the id it got, and `sandtable env` prints the mapping. See [Connect your app](../apps/connect.md).

Allocating the same hint twice would fail or make a second party, so the seed first looks for a party with that hint on the participant and takes it if there is one. That is what makes seeding safe to repeat after a crash.

## Users and rights

A user names its validator and a list of rights. Party rights name aliases hosted on the same validator:

| Right | Allows |
| --- | --- |
| `{ "actAs": "alice" }` | Submitting commands as alice, and reading what alice can see |
| `{ "readAs": "alice" }` | Reading what alice can see |
| `{ "executeAs": "alice" }` | Preparing and executing submissions as alice, without reading |
| `{ "actAsAnyParty": true }`, `{ "readAsAnyParty": true }`, `{ "executeAsAnyParty": true }` | The same, for every party on the participant |
| `{ "participantAdmin": true }` | Managing users, rights, parties, and packages. Not acting or reading as a party |

`primaryParty` sets the party the user acts and reads as by default. `ledger-api-user` and `st-reader` belong to Sandtable and cannot be declared. See [Permissions](../ui/permissions.md).

## DARs

A DAR entry names a file, relative to `sandtable.json`, and the validators to upload it to. Its packages are vetted on upload. The lock records the file's checksum and its main package. With the daemon's `--frozen` flag, a plan refuses a DAR whose bytes differ from the lock instead of updating the lock.

## Seed only adds

- **Each entry is applied once per unit.** Sandtable records each entry it applied, with a fingerprint of it. Running the seed again skips what is done. An edited entry is applied again.
- **Removing an entry deletes nothing on the ledger.** The party, user, or package stays, and shows as not in the spec.
- **Contracts are not part of the seed.** Seed scripts, which will create them, are planned for milestone M3's remaining work.

## Adding what you made to the spec

A party, user, or DAR you make from the Deploy or Permissions screens, or with the CLI, is not written into the spec behind your back. It shows as "not in spec", with an **Add to spec** action that shows the exact changes before it writes them:

```sh
npx sandtable spec add party --id dave --on bank-b --preview   # show the change
npx sandtable spec add party --id dave --on bank-b             # write it, and plan the new revision
npx sandtable user adopt alice-app --on bank-a                  # a user, with the parties its rights name
```

A user brings along the parties its rights name, when the spec does not have them yet. Some things cannot be added: a validator's operator party, Sandtable's own users, and rights that name a party hosted on another validator.

Every uploaded DAR is also kept under `.sandtable/<network>/dars/`, by checksum. Adding a DAR you uploaded from the browser records that copy's path, which is not committed, and the answer says so. A DAR the CLI uploaded from inside your project is recorded under its own path instead, which keeps the spec portable.
