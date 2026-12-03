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

Units come up first. The seed then runs on each validator in four steps. It allocates the validator's parties, hosts them on other validators, creates its users with their rights and primary parties, and uploads its DARs, vetting each one. Within each step, entries run in the order you wrote them.

## Parties and aliases

You declare a party by its **alias**, the name you use in the spec, the UI, the CLI, and your application's settings. The ledger gives it an id such as `alice::1220fa1d…`, which differs on every network. Sandtable allocates the party with its alias as the hint, records the id it got, and `sandtable env` prints the mapping. See [Connect your app](../apps/connect.md).

Sandtable's own user `ledger-api-user` gets act-as for each party on the validator that allocates it, so that the [Deploy](../ui/deploy.md) screen's Submit tab can submit as the party. The user's admin right does not include that. A party allocated by an earlier version of Sandtable gets the right the next time the seed applies its entry, or when you run `sandtable grant ledger-api-user actAs:<alias> --on <validator>`.

Allocating the same hint twice would fail or make a second party, so the seed first looks for a party with that hint on the participant and takes it if there is one. This makes seeding safe to repeat after a crash.

## A party on several validators

A party can be hosted by more than one validator. `on` names the validator that allocates the party, which makes that validator its owner. `alsoOn` lists the others, each with how it hosts the party:

| Permission | The validator |
| --- | --- |
| `submission` | Submits commands for the party, and confirms its transactions |
| `confirmation` | Confirms the party's transactions and receives them, but does not submit |
| `observation` | Receives the party's transactions, and confirms nothing |

`permission` sets how `on` hosts the party, and it defaults to `submission`. `threshold` is how many hosts with `submission` or `confirmation` must confirm a transaction for the party, and it defaults to 1.

In this example, one validator acts for the party and two confirm for it, any one of which is enough:

```json
{ "alias": "treasury", "on": "bank-a", "alsoOn": { "bank-b": "confirmation", "bank-c": "confirmation" } }
```

In this one, the party's transactions need two of its three hosts to confirm:

```json
{
  "alias": "treasury",
  "on": "bank-a",
  "permission": "confirmation",
  "alsoOn": { "bank-b": "confirmation", "bank-c": "confirmation" },
  "threshold": 2
}
```

`sandtable check` holds a party to Canton's rules:

- Every host is a validator of the spec. In an app spec, it is one of the app's own validators.
- At least one host confirms, and the threshold is at most the number of hosts with `submission` or `confirmation`.
- With a threshold above 1, no host has `submission`, because Canton refuses such a party's submissions (`DECENTRALIZED_PARTY_CANNOT_SUBMIT`). Instead, such a party acts through contracts created while its threshold was 1, as the DSO party does.
- A user acts as the party (`actAs`, `executeAs`) only on a host with `submission`, and reads as it (`readAs`, `primaryParty`) on any host.

Give every host the DARs of the party's contracts by listing the host in those DARs' `on`. A host must have vetted a contract's package to take part in its transactions. If a host has not, every submission as the party is refused (`JSON_API_PACKAGE_SELECTION_FAILED`), even when that host only observes. `sandtable check` does not check this yet.

The seed allocates the party on `on` and then hosts it on the others. `on` and each new host sign the same hosting change, and nothing restarts. A change that adds no host, such as a new threshold or a removed host, needs only the signature of `on`. A host without `submission` cannot submit as the party, and the node refuses such a submission with `NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT`. Changing a party's hosts, permissions, or threshold later is a plan step, and it also runs without a restart. For now, adding a host to a party that already has contracts is refused, because its contracts would have to be copied to the new host first.

## Users and rights

A user names its validator and a list of rights, and party rights name aliases hosted on the same validator. Acting as a party needs the party hosted there with `submission`, while reading as it works with any permission:

| Right | Allows |
| --- | --- |
| `{ "actAs": "alice" }` | Submitting commands as alice, and reading what alice can see |
| `{ "readAs": "alice" }` | Reading what alice can see |
| `{ "executeAs": "alice" }` | Preparing and executing submissions as alice, without reading |
| `{ "actAsAnyParty": true }`, `{ "readAsAnyParty": true }`, `{ "executeAsAnyParty": true }` | The same, for every party on the participant |
| `{ "participantAdmin": true }` | Managing users, rights, parties, and packages. Not acting or reading as a party |

`primaryParty` sets the party the user acts and reads as by default. `ledger-api-user` and `st-reader` belong to Sandtable and cannot be declared. See [Permissions](../ui/permissions.md).

## DARs

A DAR entry names a file and the validators to upload it to. The path is relative to the file that lists it: `sandtable.json` for the network spec's own seed, and the app spec for an app's, as its workflow paths are, so an app's folder keeps working wherever the network spec names it from. When the file is missing, `sandtable check` names the file that lists it, the path as written there, and the full path it looked for. Its packages are vetted on upload, and the lock records the file's checksum and its main package. With the daemon's `--frozen` flag, a plan refuses a DAR whose bytes differ from the lock instead of updating the lock.

An entry may also give the file's `sha256`, and then `sandtable check`, `sandtable start`, and the seed refuse a file with any other checksum.

A DAR you do not keep in your project can be named by `url` instead of `path`, with its `sha256`, which is then required:

```json
{ "url": "https://example.com/dars/app-1.0.0.dar", "sha256": "<64 hexadecimal digits>", "on": ["bank-a"] }
```

`sandtable start` and `sandtable check` download it over https, or over http from this machine, and check it against its sha256 before anything uses it. A download with any other sha256 stops them, and the error names both checksums. They keep the checked file in Sandtable's home, `~/Sandtable/cache/sha256` (or the folder `SANDTABLE_HOME` names), so it is downloaded once. They also put a copy in your project's `.sandtable/_downloads/`, where the seed reads it. Only these two commands download, so if you start the daemon yourself, run `sandtable check` first.

## Seed only adds

- **Each entry is applied once per unit.** Sandtable records each entry it applied, together with a fingerprint of it, so running the seed again skips what is done. An entry you edit is applied again.
- **Removing an entry deletes nothing on the ledger.** The party, user, or package stays, and shows as not in the spec.
- **Contracts are not part of the seed.** Create them with your app's own scripts, through the endpoints and tokens [Connect](../apps/connect.md) gives you, or with Deploy's **Submit**.

## Adding what you made to the spec

A party, user, or DAR you make from the Deploy or Permissions screens, or with the CLI, stays out of the spec until you add it there yourself. It shows as "not in spec", with an **Add to spec** action that shows the exact changes before it writes them:

```sh
sandtable spec add party --id dave --on bank-b --preview   # show the change
sandtable spec add party --id dave --on bank-b             # write it, and plan the new revision
sandtable user adopt alice-app --on bank-a                  # a user, with the parties its rights name
```

Adding a user also adds the parties its rights name, if the spec does not have them yet. You cannot add a validator's operator party, Sandtable's own users, or rights that name a party hosted on another validator.

Sandtable also keeps every uploaded DAR under `.sandtable/<network>/dars/`, by checksum. When you add a DAR you uploaded from the browser, the spec records that copy's path, which is not committed, and the response tells you so. A DAR that the CLI uploaded from inside your project is recorded under its own path instead, which keeps the spec portable.
