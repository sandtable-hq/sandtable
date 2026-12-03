# @sandtable/unit-validator

The `validator` unit kind: one participant, one Splice validator app, and two databases. It implements `UnitKind<ValidatorUnitSpec>` from `@sandtable/model`.

A validator is configuration, not a process. `contribute` returns a participant block for a shared Canton process and a validator app block for a shared Splice process, modeled on upstream LocalNet's `app-user` role files. Which processes run them is the layout's choice (`layouts/shared`), and nothing here refers to containers.

## What it contributes

For a validator `bank-a` whose port block starts at 21100:

| Field | Value |
| --- | --- |
| `canton.conf` | `canton.participants.bank-a = ${_participant} { ... }`: database name, health ports, Ledger, Admin, and JSON API ports |
| `canton.authConf` | Ledger API auth: HS256 tokens signed with `unsafe` for `https://canton.network.global`, and `ledger-api-user` as an admin user |
| `splice.conf` | `canton.validator-apps.bank-a-validator_backend = ${_validator_backend} { ... }`: the onboarding secret by variable name, database, pool, ports, party hint `st-banka-1`, participant identifier `bank-a`, traffic top-up settings |
| `splice.authConf` | The validator app's ledger and API auth, wallet user `bank-a` |
| `databases` | `participant-bank-a`, `validator-bank-a` |
| `ports` | `ledger-api` 21101 (gRPC), `admin-api` 21102 (gRPC, no auth), `validator-api` 21103, `json-api` 21175 |
| `env` | `SANDTABLE_ONBOARDING_SECRET_BANK_A`, once the SV has issued it. Empty before |
| `additionalConfig.canton` | The participant's pools: `max-connections = 8` and `parameters.ledger-api-server.indexer.ingestion-parallelism = 2` |
| `memoryMiB` | 300 |
| `databaseConnections` | 29: 21 for the participant and 8 for the validator app, as measured |

The node listens inside its process on the same numbers it is published on. Offsets inside the block: +00 HTTP health, +01 Ledger API, +02 Admin API, +03 validator app, +61 gRPC health, +75 JSON API (PLAN.md section 6.5). The health ports are not published.

## Steps

| Action | Phase | Step | Class | Probe |
| --- | --- | --- | --- | --- |
| join | prepare | `<id>:issue-onboarding-secret`: the SV issues a secret, stored in `state.units[id].onboardingSecret` | safe | A secret in state means done |
| join | settle | `<id>:wait-ready`: polls the validator app until it is ready | safe | `validatorApp(id).ready()` |
| join | settle | `<id>:record-identity`: records the participant id and operator party | safe | Both in state means done |
| join | settle | `<id>:create-reader-user`: creates `st-reader` with `readAsAnyParty`, or grants the right if the user exists without it | safe | The user's rights include `readAsAnyParty`. Not found is not done, any other failure is unknown |
| leave | settle | `<id>:depart`: moves the instance into `state.departed` and forgets its secret and port block | destructive | No entry in `state.units` means done |
| seed | settle | `<id>:seed-parties`: allocates each spec party on this validator with `partyHintForAlias(alias)`, after looking for a local party with that hint first, and records alias to party id in `state.units[id].parties`. `ledger-api-user` gets `CanActAs` for each party, in the allocation call (`userId`), or granted when a party found by its hint lacks it, so the deploy feature can submit as seed parties | safe | Every party entry recorded as done with its current fingerprint |
| seed | settle | `<id>:seed-users`: creates each user with its rights and primary party, aliases resolved to this unit's parties; a user that exists gets the rights it lacks, and the entry's primary party when it has another or none | safe | Every user entry done with its current fingerprint |
| seed | settle | `<id>:seed-dars`: uploads each DAR that targets this validator, with `vetAllPackages`, reading it from the spec's folder | safe | Every DAR done with the sha256 of its bytes now. A file that cannot be read is unknown |

Every Ledger API call is made as `ledger-api-user`, upstream LocalNet's admin user.

`connectivity` (the model's `UnitKind.connectivity`) gives the steps for taking the validator offline and bringing it back online (PLAN.md section 6.7). Its hosts keep running and nothing restarts, so both are safe. Both go through the participant's Admin API (`NodeAccess.admin(id).participant`), which has no auth and takes no actor.

| Direction | Step | Class | Probe |
| --- | --- | --- | --- |
| offline | `<id>:disconnect`: lists the participant's synchronizers and disconnects each connected one by alias, then lists them again and fails, naming what reconnected it, if any is connected again at once | safe | Done when none is connected. A list that cannot be read is unknown |
| online | `<id>:reconnect`: connects each active registration that is not connected. One that answers false (its synchronizer did not answer) fails the step and is named | safe | Done when every active registration is connected. Unknown when the list cannot be read |

The disconnect step says what it interrupts: the validator stops seeing and confirming transactions, and its apps get errors, until it is brought online; nothing is lost. The engine runs it again after any restart of the shared hosts, because a participant connects to its synchronizers by itself when it starts; when the participant is still disconnected, its probe skips it.

`probe` reports `absent` for a unit not in state or without a secret yet, `stopped` for a parked one, `removing` for a condemned one, and otherwise asks the participant and the validator app: `running` when both are ready, `degraded` when one answers and something is not ready, and `unknown` when neither can be reached. It never reports `absent` for a node it cannot reach.

For a validator whose intent is offline, it first lists the participant's synchronizers through the Admin API: `stopped` with the detail "offline: ..." when none is connected; when one is connected again, the usual `running` or `degraded`, with a detail that says it should be offline and names the synchronizer; and `unknown` when the list cannot be read or there is no Admin API access. It never reports offline, or online, by guess.

## Decisions

**Seed entries are recorded one by one.** Each entry's outcome goes in `state.units[id].seed`, keyed `party:<alias>`, `user:<id>`, or `dar:<path>`, with its fingerprint: the model's `revisionOf` of the entry as written, or a DAR's sha256. A done entry with the same fingerprint is skipped, so a rerun changes nothing and an edited entry is applied again. A failed entry is recorded as failed with why, and the step fails after trying the others. Seed only adds: no right is revoked and no party is removed. The planner in `packages/services` compares the same keys and fingerprints to decide whether a unit needs seeding.

**Party allocation is probed by listing.** Allocating twice with the same hint fails, so the step lists the participant's parties and takes a local one with the hint before it allocates. A step interrupted between the allocation and saving state finds the party when it runs again.

**DAR paths stay as the spec writes them.** A spec writes DAR paths relative to its own folder. The step reads the file at the path resolved against `StepContext.specDir`, and keys its record with the path as written, so the same checkout in another folder has the same records. A record made before `specDir` existed, keyed by the resolved path and done with the same bytes, moves to the new key without a second upload.

**The secret is kept as issued.** It is never replaced or blanked, because a changed value would make the shared process restart, and the SV may already have used it to grant a license (spike, F15 case c7). How long a local SV's secret stays valid is not known yet (PLAN.md section 7.5), so it is kept indefinitely.

**The participant's pool sizes are extra configuration, not part of its block.** They travel in an `ADDITIONAL_CONFIG_*` variable, as the SV's do. The spike had them inside the block (E12 and E14). HOCON reads both the same way, because the extra configuration is read after the main configuration and its keys are merged into the participant's block. The validator app's own pool stays in its block, as in the spike.

**The identity is checked when it is recorded.** The participant id must start with `<id>::`, which the participant identifier in the block asks for, and the operator party must start with the unit's party hint. A mix-up of ports between nodes fails the join here.

**Party hints come from the model.** `partyHint(id)` gives `st-<id without hyphens>-1`. The spec rules reject ids whose hints are invalid or clash.

**Offline is checked at once, and the open question is named.** Whether the validator app connects a disconnected participant again by itself is open (PLAN.md section 6.7, spike E13). The disconnect step lists the synchronizers again right after it disconnects, and if one is connected again it fails with a message that says so, rather than leaving the engine's generic "the step ran, but its effect is not there". A reconnection that comes later shows in `probe`.

## Tests

`npm test` from the repository root. The tests use small local fakes for node access and, for going offline and online, the testkit's `FakeAdmin`. They run without Docker.
