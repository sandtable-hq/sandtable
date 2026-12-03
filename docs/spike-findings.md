# M0 spike findings

Sandtable was called Canton Workbench when these experiments ran. The names the spike gave real resources keep their old form: the `wb-e12` network and its containers and volumes, other `wb-` projects, and the files under `.workbench/`.

Results of the experiments in the Milestones section of [PLAN.md](../PLAN.md). Scripts are in [e2e/spike](../e2e/spike). Raw results of each run are written to `.workbench/spike/results/`, which is not committed.

Last updated 2026-12-02, with F29 to F34.

## Status

| # | Experiment | Status |
| --- | --- | --- |
| E1 | SV unit alone | Passed. See F8 |
| E2 | Three validators, isolated and linked | Passed with one real validator, including a stop and start of the hub (F10). Naming passed with three skeleton validators, with a negative control (F11, F12). Two real validators at once not run: not enough Docker memory |
| E3 | Intent survives restarts | Partly passed. After an unplanned Docker Desktop failure and a restart, nothing started by itself (F20). A deliberate restart with a stopped network, and the label test, not run |
| E4 | Interrupted operations | Passed. See F15 |
| E5 | Remove and re-add | Passed. See F16 |
| E6 | Read paths | Passed. See F19 |
| E7 | Auth | Not run |
| E8 | Traffic basics | Partly run (2026-12-02): fee settings, paid costs, and each envelope's cost from the sequencer, on a live network. See F27 and F28 |
| E9 | Second synchronizer, light | Not run |
| E10 | Budgets | sv unit and one validator measured. Targets missed. See F9 |
| E11 | Validators sharing Java processes (added after E10) | Passed. An SV and ten real validators run in 6.9 GB. See F13 |
| E12 | Every validator generated | Passed. See F14 |
| E13 | Park, bring back, take offline | Parking passed. See F16. Taking offline is built over the Admin API, with its scenario in `e2e/network/offline.qual.ts`; not run yet |
| E14 | Postgres connections (added after E13) | Passed. See F18 |
| E15 | The JSON Ledger API behind the app gateway (phase A0) | Passed: all 14 questions answered. See F21 |
| E16 | Containers reaching loopback ports through `host.docker.internal` (phase A0) | Passed on Docker Desktop. See F22 |
| E17 | Wallets and Canton Coin per validator (phase A0) | Passed. See F23 |
| E18 | PQS on a shared-layout participant (phase A0) | Partly: image, configuration, and auth settled; ingest and license not run, from a bug since fixed. See F24 |
| E19 | What CN Quickstart's licensing app needs (phase A0) | Passed. See F25 |
| E20 | Command completions, and with which rights (phase A0) | Passed. See F26 |
| E21 | A party hosted on three validators with different permissions (milestone B) | Passed (2026-12-02). See F30, and F29 for the hosting suite |
| E22 | A decentralized namespace and a party in it (milestone B) | Passed (2026-12-02). See F31 |
| E23 | A transaction's envelopes, views, and recipients, and members' traffic (milestone M5, phase T1) | Passed (2026-12-02, second attempt, after a decoding fix). See F32 |

## Findings so far

F1 to F6 involved no running container. F7 onward are from live runs on the reference machine with Docker at 7.65 GiB.

### F1. Pin upstream files, not the release bundle

The release bundle `0.10.3_splice-node.tar.gz` is 913 MB. The sv and validator units need 29 files from it, 68 KB in total, and the same files are in the git tree at tag `0.10.3`.

Decision: the stack manifest names the repository, tag, and folder, and pins every file by sha256. `stacks/splice-0.10.3.json` has all 29. The cache is filled on first use and every file is verified before use.

```
node e2e/spike/pin-upstream.ts splice-0.10.3 validator sv
```

This removes the open question of whether the bundle matches the git tree.

### F2. Image sizes

From the registry manifests for ARM64, compressed, nothing pulled:

| Image | Size |
| --- | --- |
| `canton-participant`, `canton-domain`, `canton` | 623 MB each |
| `validator-app`, `scan-app`, `sv-app` | 1221 MB each |
| `wallet-web-ui`, `ans-web-ui`, `sv-web-ui`, `scan-web-ui` | 8 to 9 MB each |

The images share most layers. All of them together are 1.55 GB of unique layers. Disk is not the constraint the plan feared. Size on disk after unpacking is still to be measured in E10.

### F3. The sv unit resolves cleanly against the real upstream file

```
node e2e/spike/e1-sv.ts --config-only
```

With upstream `sv/compose.yaml`, upstream `.env`, and our generated overlay and env file:

- Six services are active: `participant`, `postgres-splice-sv`, `scan`, `sequencer-mediator`, `sv-app`, `validator`. The three web UIs and nginx are off behind the `ui` profile.
- The project is `wb-spike-global`. Networks are `wb-spike-global_splice-sv-private` and `wb-spike-global_splice-sv-public`. The volume is `wb-spike-global_postgres-splice-sv`.
- Every published port is on 127.0.0.1 inside the unit's block.
- Restart policy is `no` on the five JVM services. A container that crashes while starting is started again by the script, up to five times, and every such restart is recorded.
- Memory limits and `JAVA_TOOL_OPTIONS` from the overlay are applied. The Postgres command is replaced.
- The bind mount of `postgres-entrypoint.sh` resolves into the read-only cache, as intended by `--project-directory`.

### F4. The validator unit resolves cleanly, with one surprise

```
node e2e/spike/e2-validators.ts --config-only
```

With upstream `validator/compose.yaml`, `compose-disable-auth.yaml`, `compose-traffic-topups.yaml`, upstream `.env`, and our overlay and env file:

- Active services: `participant`, `validator`, `postgres-splice`, `uplink-val-a-global`, and upstream's one-shot `chown-domain-upgrade-dump`. UIs and nginx are off.
- `uplink-val-a-global` is on the unit's private network under the names `scan`, `sv-app`, and `sequencer-mediator`, and on the SV's public network. No other service joins a foreign network. The static half of the linking rule passes.
- `participant` and `validator` wait for the uplink to start. Upstream's own dependencies are kept.
- Every variable upstream's `start.sh` exports is set from `unit.env`, and the memory and JVM variables override upstream's 20 GB and 8 GB defaults.

Surprise: upstream's `chown-domain-upgrade-dump` helper names no network, so Compose creates a `default` network for it. Each validator unit therefore has two networks, not one. This is harmless for naming, because nothing else is on that network, but it doubles the number of Docker networks validators use.

### F5. Toolchain

- TypeScript is pinned to 6.0.3. The current `latest` is 7.0.2, the native rewrite released on 2026-07-08, which the dependency policy treats as too new.
- `npm run typecheck` passes on the spike code.
- The spike runs from TypeScript sources on Node 22.18 with no build step.

### F6. Changes after the second review of the plan

An independent reviewer tried to break plan v3. Four of its findings changed the spike code before anything ran:

- **Restart policy is `no`, not `on-failure`.** By a reading of Docker's source, `on-failure` restarts any container whose last exit code was not zero when the Docker daemon starts, which would bring back stopped units. The scripts now start crashed containers again themselves (`supervisedUp` in `lib/compose.ts`), at most five times, and record each restart. E3 has to confirm both halves on the installed Docker.
- **The uplink is named `uplink-<unit>-<hub>`**, so its name is unique on the hub's network as well. It already looked names up at run time instead of pinning the first address. E2 now stops and starts the hub as one of its random cycles, which is the case a pinned address would not survive.
- **The onboarding secret is stored and reused**, in `onboarding.json` next to the unit, and never blanked. A changed value in the rendered env would make Compose recreate the validator container.
- **Names are capped** at 16 characters for a network and 20 for a unit, so that container names fit in a host name.

Also from the review, checked here against the 3.7.5 OpenAPI document and the upstream files: the right `CanActAsAnyParty` exists, `/v2/commands/completions` is deprecated in favor of `/v2/commands/command-completions`, a participant-wide read does not return `paidTrafficCost`, `/v2/state/convert-record-time-to-offset` separates "not observed yet" from "before connection or pruned", and upstream's own health check uses `/api/validator/readyz`, `/api/scan/readyz`, and `/api/sv/readyz`.

### F7. `restart: always` seen live on the reference machine

When Docker Desktop was started for E1, an unrelated project on this machine, built on upstream LocalNet, came up by itself: its `canton` and `splice` containers carry `restart: always` and started with 4 GB and 3 GB limits. Its Postgres has no restart policy and stayed down, so its nginx went into a restart loop.

This is the behavior section 7.8 of the plan rules out for Sandtable's units: a network that starts at every Docker start, half of it, and against nothing the developer asked for. Those containers were stopped, with their data kept, before E1 ran.

Docker Desktop reported 7.65 GiB of memory, not the 10 GB the budgets assume. E1 ran at 7.65 GiB.

### F8. E1: the sv unit runs alone from the upstream file

```
node e2e/spike/e1-sv.ts
```

- Built from upstream `sv/compose.yaml` plus our overlay, it founded its network, Scan answered, and `POST /api/sv/v0/devnet/onboard/validator/prepare` returned a 220-character secret.
- Cold start to ready: 230 seconds and 213 seconds in two runs. A restart of the already founded unit: 58 to 82 seconds. Pulling the images took 40 seconds.
- Under `restart: "no"` no container needed a restart in any run where memory was sufficient.
- Readiness endpoints that answer 200: `/api/scan/readyz`, `/api/scan/livez`, `/api/sv/readyz`, `/api/validator/readyz`, and `/readyz`, `/livez`, `/v2/version` on the participant's JSON API. The SV's own validator app is the last to become ready, about a minute after Scan.
- Images on disk for the sv unit: 2.6 GB added.

### F9. Memory: the targets are missed, and why

Three configurations were run for the sv unit.

| Configuration | Result |
| --- | --- |
| First guess: limits 768 to 1536 MB, heap 70% of the limit | Works. 5.4 to 5.6 GB, every JVM sitting at its limit |
| The same at 60% | Fails. `participant` and `validator` are killed for exceeding their limit (exit 137) until the supervisor gives up after five restarts |
| Fixed heaps: 256 to 512 MB, limits 768 to 1280 MB | Works after one correction. 4.4 to 4.7 GB |

The correction: a validator app with a 256 MB heap dies with `java.lang.OutOfMemoryError: Java heap space` while starting (exit 134). 448 MB works.

What each JVM holds at idle after a forced collection, read with `jcmd`:

| Service | Live heap | Class metadata | Resident memory |
| --- | --- | --- | --- |
| `participant` | 224 MB | 333 MB | 1359 MB |
| `sequencer-mediator` | 123 MB | 249 MB | 1012 MB |
| `validator` | 187 MB | 245 MB | 837 MB |
| `scan` | 119 MB | 194 MB | 791 MB |
| `sv-app` | 109 MB | 218 MB | 766 MB |

The live heap is the small part. Class metadata, compiled code, and threads are fixed costs per JVM, so each JVM costs 0.7 to 1.1 GB however small its heap is made. Sizing the heap as a share of the limit made this worse, because the heap grew into the room the rest needed.

Measured totals with the working settings:

| Unit | Memory at idle |
| --- | --- |
| sv unit: five JVMs and Postgres | 4.4 to 4.7 GB |
| validator unit: two JVMs, Postgres, uplink | 2.1 to 2.4 GB |
| uplink alone | 2 MB |

So the sv unit and one validator need about 6.8 GB, against a target of 6. Each further validator needs about 2.4 GB, against a target of 1.75. Three validators would need about 11.7 GB. The working limits are in `e2e/spike/lib/units.ts`.

Tuning will not close this gap. The remaining lever is the number of JVMs, which is the packed sv fallback in section 3 of the plan.

### F10. E2 with one validator: the uplink works, and survives a hub restart

```
node e2e/spike/e2-validators.ts --count 1 --cycles 2
```

- The proxy image includes nginx's stream module, and the uplink started with our configuration.
- The validator onboarded through its uplink: secret from the SV, Scan, SV app, and sequencer were all reached under the names upstream's local-SV mode uses. Ready after 238 seconds with no restarts.
- Its participant is connected to the `global` synchronizer, and the validator's operator party is hosted on its own participant.
- **Hub restart.** The sv unit was stopped and started under the running validator. All three hub containers came back with different addresses on the hub's network: Scan moved from 172.21.0.2 to .4, the SV app from .3 to .2, the sequencer from .4 to .3. A proxy that had pinned the first addresses would have sent Scan traffic to the SV app. The validator was ready and connected afterwards without being touched.
- **Validator restart.** Stopped and started, ready again, same participant id.
- **Exit codes after a stop:** every JVM container exits with 143, Postgres and nginx with 0. This is the case in which, by the reading of Docker's source, an `on-failure` policy would restart stopped containers when Docker restarts. It supports the choice of `restart: "no"`.

Not yet shown: that two validators do not cross. One validator plus the sv unit already fills Docker's 7.65 GiB.

### F11. Naming tested with skeleton validators

```
node e2e/spike/e2b-naming.ts --count 3
```

Two real validators do not fit in 7.65 GiB next to the sv unit. But whether units resolve each other's services is a property of Docker networking, not of what runs in the containers. So this run used skeleton validators: the same upstream compose files, the same overlay, networks, aliases, and uplink as a real validator, with `participant`, `validator`, and `postgres-splice` replaced by an idle image. Three of them ran next to the real sv unit and the real validator `val-a`, for five units in total.

Each container was then asked directly what every name resolves to.

| Asked from | Names | Expected | Result |
| --- | --- | --- | --- |
| `participant` and `validator` of each skeleton | `participant`, `validator`, `postgres-splice` | The unit's own container, one address | 18 of 18 |
| The same | `scan`, `sv-app`, `sequencer-mediator` | The unit's own uplink, one address | 18 of 18 |
| The SV's `scan`, `sv-app`, `sequencer-mediator`, which sit on both SV networks | `participant`, `validator`, `postgres-splice-sv` | The SV's own container, one address | 9 of 9 |

Connections from each skeleton to the hub through its uplink: Scan and the SV app answered HTTP 200 and the sequencer port was open, 9 of 9.

The real validator, started again before this run, was ready in 147 seconds and still attached to its own participant.

What this does not show is two real validators doing work at the same time. That is a question about behavior and memory, not naming.

### F12. Negative control: upstream's way of linking collides, depending on how names sort

```
node e2e/spike/e2c-negative-control.ts aa-spike-negctl
node e2e/spike/e2c-negative-control.ts zz-spike-negctl
```

Two skeleton units were linked the way upstream's local-SV file does it, with `participant` and `validator` attached to a shared network. The control uses its own throwaway network and touches no real unit.

| Shared network name | What each unit's `validator` gets for `participant` |
| --- | --- |
| Sorts before the units' own networks (`aa-...`) | Two addresses: its own participant and the other unit's |
| Sorts after them (`zz-...`, and the first attempt `wb-spike-negctl`) | One address: its own |

So on this Docker version a name is answered from the attached network whose name sorts first, and all containers answering to the name on that network are returned. Upstream's shared network is `splice-sv_splice-sv-public`, which sorts before `splice-validator_splice_validator`, so a second validator linked upstream's way would collide.

Two conclusions. The naming test in F11 can fail, and does when the rule is broken. And the rule is needed: without it, whether units cross depends on how their names happen to sort. The static check on the merged config objected to both control units before they started.

### F13. E11: ten real validators in 6.9 GB, by sharing Java processes

```
node e2e/spike/e11-packed.ts --extra 0
node e2e/spike/e11-packed.ts --extra 5
node e2e/spike/e11-packed.ts --extra 9 --canton-heap 2304 --splice-heap 1024 --participant-pool 12 --validator-pool 8
```

F9 showed that a validator is expensive because of the number of Java processes, not because of what it does. Canton can run many nodes in one process, and so can the Splice app. Upstream LocalNet is built that way: one `canton` container for every participant, sequencer, and mediator, one `splice` container for every Splice app, one Postgres.

This experiment runs upstream LocalNet's files unmodified for the SV and one validator, with upstream's `app-user` role switched off. That role's config include slot is then used to add validators: for each one, a participant block in the Canton process, a validator app block in the Splice process, and two databases. About 25 lines of config per validator, modeled on upstream's own `app-user` files.

Measured at idle with Docker at 7.65 GiB:

| Network | Total | `canton` | `splice` | `postgres` |
| --- | --- | --- | --- | --- |
| SV and 1 validator, as upstream ships it | 5.1 GB | 2403 MB | 1580 MB | 1068 MB |
| SV and 6 validators | 6.8 GB | 3537 MB | 1519 MB | 1741 MB |
| SV and 10 validators, heaps and connection pools tightened | 6.9 GB | 3345 MB | 1566 MB | 1935 MB |

For comparison, one process per component (F9) needs 6.8 GB for an SV and one validator, and 2.4 GB for each further validator.

What an added validator costs here:

- In the Canton process: about 100 MB of live heap and about 120 threads. Live heap went from 417 MB with two participants to 917 MB with seven and 1258 MB with eleven.
- In the Splice process: almost nothing. Live heap went from 218 MB to 245 MB across all eleven apps.
- In Postgres: about 135 MB with upstream's pool of 32 connections per node. Part of the Postgres figure is file cache.

Every added validator is a real one. Each has its own participant id, its own Splice validator app with wallet and traffic top-up settings, token-checked Ledger API access, and a connection to the global synchronizer. Nothing is simulated or removed.

Restarting both shared processes with eleven nodes in them took 58 seconds to all-ready with six validators and 95 seconds with ten.

What sharing costs:

- **Adding or removing a validator restarts the shared processes.** Every node in them is away for one to two minutes. Data is kept.
- **One bad node can stop all of them.** The first run failed because one validator's party hint was invalid, and the whole Splice process exited with it. Config has to be validated before a restart.
- **No per-node stop, memory limit, or crash.** A node cannot be stopped or killed alone. Taking it offline has to be done another way, for example by disconnecting its participant.
- **More generated config.** A unit here is HOCON blocks we write, tied to upstream's config keys, where the one-process-per-component layout only needed a small Compose overlay.
- Upstream fixes the container names (`canton`, `splice`, `postgres`), so two such networks cannot run on one machine without renaming them in the overlay.

Things to know from this run: upstream derives a validator's party hint from the Docker network name, and a hint must have the form `<organization>-<function>-<number>`, so a network name containing a hyphen breaks it. Postgres on the host already used port 5432, so the experiment moves LocalNet's to 25432.

### F14. E12: every validator generated, from one description

```
node e2e/spike/e12-shared.ts e2e/spike/networks/e12.json
```

The description is three lines: a network name, a port base, and validator ids (`bank-a`, `bank-b`, `issuer`). The script renders everything from it with `lib/shared.ts`, which is pure and has 11 unit tests that run without Docker.

What is different from E11:

- **Both of upstream's validator roles are off.** Every validator is generated the same way. The generated configuration goes into the `app-user` role's include slot, which is empty once that role is off.
- **Container names are ours:** `wb-e12-canton`, `wb-e12-splice`, `wb-e12-postgres`, and so on. The containers of E11's network, named `canton`, `splice`, `postgres`, exist next to them.
- **Upstream's port lists are replaced**, so every published port is on loopback in the network's own blocks, 21000 and up.

First run, from nothing:

| Step | Result |
| --- | --- |
| Pre-flight with E11's network still running | Refused: about 5850 MB needed, 1146 MB available |
| Phase 1: the SV alone | Ready after 135 seconds |
| Onboarding secrets | Three issued by the SV |
| Phase 2: one restart with the three validators | Ready after 100 seconds. Six databases created inside the running Postgres |

Each validator was then checked through its own JSON Ledger API: its participant id starts with its unit id (`bank-a::1220...`), it is connected to the `global` synchronizer, its operator party `wb-banka-1::...` is hosted on it, and a request without a token gets 401.

Second run, with the same description: 9 seconds, and no container was created, recreated, or restarted.

Three design points this settles:

- **Configuration directories named by content.** Compose cannot see a change inside a mounted file, only a change of the mounted path. The generated node configuration goes into `config/<hash>/`, and the overlay mounts that path. Between the phases the hash changed and Compose recreated `canton` and `splice` and nothing else. In the second run it did not change and Compose recreated nothing.
- **Postgres is never restarted for a change to the set of nodes.** New databases are created with `psql` inside the running Postgres. Postgres kept running from the first phase to the end. nginx and the web UIs were not restarted either.
- **Secrets are variables, not file content.** Onboarding secrets reach the Splice process as environment variables set in the overlay, which is owner-only. The mounted configuration refers to them by name.

Memory at idle after phase 2:

| Container | Memory |
| --- | --- |
| `canton`, heap 1240 MB from the model | 2118 MB. Live heap 627 MB |
| `splice`, heap 832 MB from the model | 1475 MB. Live heap 214 MB |
| `postgres` | 1146 MB |
| nginx and three web UIs | 33 MB |
| Total | 4.7 GB for the SV and three validators |

The pre-flight estimate is lowered from 4.8 GB plus 0.35 GB per validator to 4.2 GB plus 0.3 GB, which is still slightly above both measurements and lets ten validators pass on the reference machine.

### F15. E4: interrupted and failed changes converge

```
node e2e/spike/e4-interrupt.ts
node e2e/spike/e4-interrupt.ts --only c6,c7
```

Each scenario adds one validator to the E12 network, crashes at a named point, then runs the driver again. After every resume, each validator was checked through its own Ledger API, Scan's list of validator licenses, and the list of databases. The crash hooks are in `e12-shared.ts` (`--crash <point>`).

| Scenario | Crash | Resume |
| --- | --- | --- |
| c1 | Driver stops after the SV issued a secret, before it was saved | A new secret is issued and used. 156 s |
| c2 | Driver stops after creating the first of two databases | The second is created. 160 s |
| c6 | Compose client killed 5 s into recreating the shared hosts | The next `up` replaced the half-recreated container. 196 s |
| c4 | Splice host killed while the new validator was starting, license not yet granted | One container restart. 131 s |
| c5 | Canton host killed while the new validator was starting | One container restart. 143 s |
| c7 | Splice host killed after the SV granted the license, before the validator was ready | It resumed with the same secret. 147 s |

Every resume ended with each validator ready, its own participant, exactly one operator party, exactly one license, and its databases present. Participant ids did not change across resumes. c7 is the case that mattered most: the SV had already used the secret, and the validator still finished onboarding without a second license.

c3, the first attempt at killing Compose, hit a step where nothing was changing, so it tested nothing. The hook now fires only when the configuration adds a validator, and c6 is the corrected run.

When Compose is killed in the middle of recreating a container, the old container can be left under a temporary name, `<id>_wb-e12-canton`. The next `up` recognized it by its labels and replaced it. So containers must be found by label, never by name.

**Rollback.** A validator was given a secret the SV never issued. The validator app failed to onboard, and the whole Splice process exited with code 1, taking every validator with it. The driver saw the exited container, mounted the configuration that last became ready, restarted, and reported the change as failed, in 270 s in all. Afterwards every validator was ready with nothing duplicated, and a run without the broken validator changed nothing. Its two databases were left behind, and were removed later with an approved removal (F16).

### F16. E5 and E13: remove, re-add, park, bring back

```
node e2e/spike/e5-lifecycle.ts --only cleanup
node e2e/spike/e5-lifecycle.ts --only lifecycle
```

The driver gained two things for this:

- **Parking.** A description can list validators under `parked`. They are left out of the running configuration and keep their databases, secret, and port block.
- **Approved removal.** A validator that disappears from the description entirely is removed, which drops its databases. The driver refuses, and changes nothing, until the removal is approved by id: `--approve-removal <id,...>`.

Results, with ten validators on the network, 27 checks, all passed:

| Step | Result |
| --- | --- |
| Remove E4's broken validator without approval | Refused with exit 3. Nothing changed |
| The same, approved | Its databases dropped and its secret forgotten. It was never in the running configuration, so nothing restarted |
| Remove `c1` without approval | Refused. Nothing changed |
| Park `c2` | 170 s. `c2` stops answering, keeps its databases and its license, every other validator is ready |
| Bring `c2` back | 192 s. Ready with the same participant id, one operator party, one license |
| Remove `c1`, approved | 167 s. Its databases are dropped. The SV still lists its license |
| Add `c1` again | 228 s. Ready with a new participant id. The SV now lists two licenses for `wb-c1-1`, the old and the new |

So removing a validator from a network is not a clean undo on the synchronizer side: its license and its party remain there. The UI has to show such a validator as departed, and adding the same name again creates a second identity next to it.

### F17. Postgres is the next memory limit

With the SV and ten validators, Postgres used 1.94 of its 2 GB limit, with 762 open connections at about 2 MB each.

| Holder | Connections |
| --- | --- |
| Each generated participant | 41 |
| Each generated validator app | 8 |
| SV participant | 71 |
| Sequencer | 64 |
| Mediator, Scan, SV app, SV validator app | 32 each |

Each generated participant was given `storage.parameters.max-connections = 12`, yet holds 41. Canton's documentation says a participant opens up to `X + Y + 2` connections, where X is that setting and Y is the indexer's ingestion parallelism. So the indexer pool is most of it. The documented key for Y is `parameters.ledger-api-server-parameters.indexer.ingestion-parallelism`, but the release notes of recent versions name indexer settings under `ledger-api.indexer`, so the key valid for the pinned Canton version has to be found before it is used. A wrong key would stop the shared Canton process.

Reducing each participant to about 15 connections would save roughly 0.5 GB with ten validators. That is experiment E14. Until then, a network's Postgres limit should be set when it is created, sized for its largest planned size, because changing the limit later restarts Postgres.

### F18. E14: smaller database pools

The setting for the indexer's pool, read from the Canton 3.7.4 jar with `javap` in a throwaway container: `ParticipantNodeParameterConfig` has `ledgerApiServer`, which has `indexer`, which has `ingestionParallelism`. So the key is `canton.participants.<name>.parameters.ledger-api-server.indexer.ingestion-parallelism`. Canton's documentation shows `ledger-api-server-parameters`, which does not exist in this version.

Both shared images append any `ADDITIONAL_CONFIG_*` variable after their main configuration (`/app/entrypoint.sh`). That is how the SV's own participant gets smaller pools without changing upstream's `sv` role files.

Applied to the running network with ten validators, in one restart of 151 seconds:

| | Before | After |
| --- | --- | --- |
| Generated participant | max-connections 12, upstream's indexer default: 41 connections | max-connections 8, ingestion parallelism 2: 21 connections |
| SV participant | 71 connections | max-connections 16, ingestion parallelism 4: 35 connections |
| All of Postgres | 762 connections, 1.94 GB | 526 connections, 1.53 GB |
| Whole network at idle | About 6.7 GB | 6.3 GB |

Every validator came back with its own identity and passed the driver's checks. The sequencer (64), mediator, Scan, SV app, and SV validator app (32 each) were left at upstream's sizes. The remaining 21 per generated participant are more than `max-connections + parallelism + 2` would predict, so another pool exists that was not found.

### F19. E6: read paths through the JSON Ledger API

```
node e2e/spike/e6-read-paths.ts e2e/spike/networks/e12-ten.json
```

Two transactions were created through bank-a's wallet API: a tap (bank-a and the DSO party, which the SV hosts) and a transfer offer from bank-a to bank-b. Each was then read from bank-a, bank-b, issuer, and the SV participant, as a reader user with `CanReadAsAnyParty` created on each.

| | bank-a | bank-b | issuer | SV |
| --- | --- | --- | --- | --- |
| Tap | Found, offset 324 | `UPDATE_NOT_FOUND` | `UPDATE_NOT_FOUND` | Found, offset 928 |
| Transfer offer | Found, offset 327 | Found, offset 305 | `UPDATE_NOT_FOUND` | `UPDATE_NOT_FOUND` |

Where a transaction was found, its update id and record time were the same on every participant, and the offsets differed. **The update id is the correlation key across participants.**

Record-time conversion, `/v2/state/convert-record-time-to-offset`:

- On a participant that saw the transaction, it returns that transaction's offset.
- On one that did not but has passed that time, it returns the offset of its last update before it.
- On issuer, which was idle, it first answered `RECORD_TIME_NOT_OBSERVED_YET`. Less than a minute later issuer had passed that time and the conversion succeeded.
- A time far in the future answers `RECORD_TIME_NOT_OBSERVED_YET`.
- A time long before the participant joined returns offset 1. The documentation says it should fail with `RECORD_TIME_NOT_FOUND`, so that case cannot be detected this way.

`/v2/state/ledger-end?synchronizer_id=<id>` returns the final record time the participant has observed on that synchronizer. Without the parameter the list is empty. This is the collector's evidence of how far a participant has come.

Other results:

- A page from `/v2/updates/get-updates-page` wraps each item: `{ update: { Transaction: { value } } }`. A page asked for transactions only carried no checkpoints.
- The paid traffic cost of the transfer offer, 5104 bytes, was returned to the participant-wide reader on bank-a as well as to a read for bank-a's party. The OpenAPI note that it is unset for a read filtering for a non-submitting party does not apply to a wildcard read on the submitting participant.
- bank-a knows 26 parties, 2 of them local.
- `/v2/package-vetting/list` on bank-a returned vetting entries for 12 participants: the SV, the ten validators, and the earlier identity of `c1`, which was removed in E5. So the vetting matrix for the whole network, departed participants included, can be read from any one participant. Topology in M2 does not need the Admin API.
- The Admin API protos for the pinned version are in the `canton` image at `/app/protobuf`, 152 files. Copied out of a stopped container with `docker cp`, all 152 match the sha256 pins now in the stack manifest, and `@grpc/proto-loader` resolves their `google/protobuf` imports by itself. Daml-LF's archive protos are among them, for reading DARs later.

### F20. E3, by accident: a Docker Desktop failure and a restart

Not planned. At 20:41 local time on 2026-11-30, while ten agents ran type checks, tests, and dev servers next to `wb-e12` (an SV and ten validators, about 6.3 GB) on the 16 GB reference machine, Docker Desktop's VM went away. Five minutes later Docker Desktop showed "unable to start". The maintainer restarted it at about 22:15.

What `docker inspect` showed afterwards:

| Container | Restart policy | Exit code | OOM-killed | Finished |
| --- | --- | --- | --- | --- |
| `wb-e12-canton` | `no` | 137 | false | 19:41:22 UTC |
| `wb-e12-splice` | `no` | 137 | false | 19:41:22 UTC |
| `wb-e12-postgres` | `no` | 137 | false | 19:41:22 UTC |
| `wb-e12-nginx` and the web UIs | `no` | 0 | false | 19:41:19 UTC |

- Every host ended within the same second with 137, and none was marked OOM-killed inside the VM. The VM itself stopped, so this looks the same as a Docker restart from inside, not like an out-of-memory kill of one container (which E1 showed as 137 with OOM-killed true).
- After Docker Desktop came back, none of the containers started by itself. `restart: "no"` holds across a Docker restart, which E3 set out to show.
- The volumes `wb-e12_postgres` and `wb-e12_domain-upgrade-dump` are still there.
- The daemon's rule for this case is the one it now implements: intent says running, the host is not running, so the host is `interrupted`, and nothing restarts it without a plan.

Still to do for E3: a deliberate Docker restart with a network whose intent is stopped, to see it stay stopped, and the label test.

Also learned: the reference machine cannot run ten agents and a ten-validator network at once. Agents' work alone (TypeScript, tests, Vite) used enough memory to take the Docker VM down. Keep parallel agent work and live networks apart.

## Phase A0, first live run

Run with `npm run a0 -- --only e15,e16,e17,e18,e19,e20,a0-stop` on 2026-12-01, 22:15 to 22:57 UTC, on the reference machine: Docker Desktop 4.86.0, engine 29.7.2, 7.7 GiB and 10 CPUs for Docker, Node 22.18.0, Compose 5.3.1, stack splice-0.10.3. Every experiment ran on `qual-a0`, a copy of the hello example (an SV, bank-a, bank-b), which used about 0.44 GB of disk. The report and every finding, with its evidence, are in the run's folder, `.sandtable/a0/20261201-221517/`, which is not committed.

Two things went wrong in the run itself, and both are fixed:

- E15 answered all 14 questions, then its test process did not exit: a page WebSocket whose handshake failed stays connected until `close()` is called, and E15 closed only the ones that had opened. The step waited for its 39-minute timeout. The runner and the qualification harness now run test files with `forceExit`, and E15 closes every socket.
- E18 and E17 looked for upstream's `compose.env` in the repository's `.sandtable/cache`, but a daemon keeps its cache in its project's folder. E18 could not name the stack's Postgres image, so it never ran PQS. They now look in the network's own folder first.

How long each took, from the step logs: `qual-a0` came up from nothing in about 4 minutes, inside E15's first test. Then E15 took 4.2 minutes, nearly all of it the waits of its idle and closing checks (148 s and 90 s); E16 8 s; E17 15 s; E18 19 s without running PQS; E19 10 s; E20 41 s; and stopping `qual-a0` 17 s. The runbook had estimated 49 minutes for these steps, 3 to 40 times each one's real time; its estimates now follow these times, which brings them to about 21 minutes. A step that runs past its limit now says how many of its tests had finished: E15's said only that it took longer than 39 minutes, though all 14 had passed.

### F21. E15: the app gateway carries the JSON Ledger API, streams included

- **HTTP:** 11 reads gave the same status, content type, and body through the gateway as directly. A submission through the gateway committed as the user the path names, and the call log recorded it with its update id. 302 active contracts came back whole through the paged endpoint: 377 KiB, 89 ms through the gateway, 172 ms directly.
- **The list endpoint** `POST /v2/state/active-contracts` answers 413 `JSON_API_MAXIMUM_LIST_ELEMENTS_NUMBER_REACHED` past 200 elements, directly and through the gateway alike. A UI reads large sets with the paged endpoint or the WebSocket, as `sandtable.js` does.
- **WebSockets:** the updates, completions (both endpoints), and active-contracts streams open through the gateway and deliver what happens after they opened, 1.3 to 1.4 s after the submission, as directly. The active-contracts stream closes with code 1000 after the snapshot. A page that offers no subprotocol, or `daml.ws.auth`, opens through the gateway. Directly, a page that offers only `jwt.token.<token>` fails the handshake: it must offer `daml.ws.auth`.
- **Idle:** a WebSocket that has sent nothing is closed by the node after 61 s, without a close frame, directly and through the gateway. A stream that has asked for something stays open: offset checkpoints keep it alive (24 in 150 s).
- **Closing:** a close the client starts gets no close frame back within 10 s, directly or through the gateway. That is the node's behavior, not the gateway's.
- **Errors:** refusals reach the page unchanged (403 `NA`, 400, 404). A stream's errors come as a JSON message on the open socket, then a close with 1000. Two error bodies differed by one byte between the two runs of the same request; they carry per-request values, and nothing points at the gateway.
- **Headers:** none changed apart from what the gateway drops by design (`Set-Cookie`, hop-by-hop headers). `Request-Timeout` and `traceparent` reach the node. The node does not compress its answers.
- **Size:** a body over the node's 10 MiB limit gets 413 directly, and got 502 `node-unreachable` through the gateway, because the node resets the connection while the body is still being sent. The gateway now answers 413 with what happened.

So PLAN.md's "the proxy must carry every call a UI makes, streams included" holds.

### F22. E16: containers reach the host's loopback ports on Docker Desktop

- `host.docker.internal` resolves from the default bridge and from the network's own Docker network, without `--add-host` (to 192.168.65.254), and with `--add-host host.docker.internal:host-gateway` (to an IPv6 address).
- A port Docker publishes on 127.0.0.1, bank-a's JSON Ledger API, answers 200 at `http://host.docker.internal:<port>` from every container.
- Sandtable's own servers on 127.0.0.1, the daemon and the app gateway, are reached, but refuse `Host: host.docker.internal:<port>` with 403, by design against DNS rebinding. With `Host: 127.0.0.1:<port>` the gateway answers 200 and the daemon 401.

So A5's services reach the validators' APIs through `host.docker.internal` with the published ports, and need neither the daemon nor the gateway. Their Compose files should still set `extra_hosts: host.docker.internal:host-gateway`, which also works here, for engines that do not define the name. Docker Engine on Linux is not checked.

### F23. E17: wallets and Canton Coin

- Every generated validator serves the wallet API under `/api/validator/v0/wallet` on its validator-api endpoint, with one wallet user named after the unit, for its operator party. Sandtable's tokens are accepted.
- The shared layout runs one wallet UI, the SV's, behind nginx for `Host: wallet.localhost`. No generated validator has one.
- A seeded user (alice-app, bob-app) is not a wallet user. Onboarding it is `POST /api/validator/v0/admin/users {name, party_id}`, an internal API, with ledger-api-user's token (its own gets 403). It keeps the seeded party and rights, and adds one right to ledger-api-user.
- A tap of 1000 as alice-app answered 200 in 0.6 s, and alice's balance went from 0 to 200000. A transfer offer of 10 from alice to bob, across the two validators, completed after bob accepted it. A token-standard transfer of 5 completed too.
- The SV's wallet UI serves bank-a through a loopback proxy that sends `/api/validator` to bank-a's validator API: the page loads and alice's status comes back. Its `config.js` is already right for shared-secret mode.

So A5 can give seeded users wallets and Canton Coin through an adapter marked unstable, and a wallet UI per validator needs no new container, only such a route.

### F24. E18: PQS, partly

- **Image:** `europe-docker.pkg.dev/da-images/public/docker/participant-query-store:3.7.4`, published per Canton release; each PQS minor supports its own Canton minor and the one before. Its manifest is readable with no credentials, so anyone can pull it: 304 MB compressed for arm64, 309 MB for amd64.
- **Configuration:** HOCON, command line, `-D` properties, or `PQS_` variables. The participant's gRPC Ledger API, its own Postgres (credentials mandatory since 3.6.1), filters by party and template, and where to start.
- **Auth:** `--source-ledger-auth OAuth`, with client credentials or a static token (`--pipeline-oauth-accesstoken`). CN Quickstart gives it a static HS256 token for a read-only user.
- **Not settled:** whether it ingests from a shared-layout participant (not run, from the bug above), and its license. No page read states PQS's license terms, and no setting takes a key. Ask Digital Asset before Sandtable pulls PQS for people by default.

### F25. E19: what CN Quickstart's licensing app needs

Read from cn-quickstart at commit `2cf01ce`. Of 35 needs, 16 are provided, 13 are provided differently, and 6 are missing.

- **Provided, checked live:** the gRPC Ledger API (answers with a token, refuses without one), the JSON API, each validator's scan proxy (`dso-party-id` as the validator's wallet user), and Scan's token registry (`/registry/metadata/v1/info`). Sandtable's tokens have the same shape as Quickstart's: HS256, claims `aud` and `sub`, the same audience. The four `splice-api-token-*-v1` packages its DAR depends on are vetted on both validators. Its app-install request commits as it sends it, with `applicationId` and `domainId: ""` as well as with the current field names.
- **Missing, for A5:** its backend and one-time registration steps (an example's own Compose services), PQS, a Postgres of its own, and a wallet UI for the user's validator (F23).

### F26. E20: command completions

- **Who sees them:** `GetCompletions` for a party shows its completions to every user who can act or read as that party, and to the participant admin and Sandtable's reader. A user with no right to the party gets 403 `NA`. Asking for every party is refused unless the user can read as any party. The deprecated `CompletionStream` shows a user only the commands it submitted itself.
- **Rejections:** a submission the node refuses at once (a missing contract, a failing Daml assertion) gets an error answer and leaves no completion. One rejected after it was accepted, such as one of two concurrent offers of one Token, gets a completion with the gRPC status (ABORTED, 10) and the node's message (`LOCAL_VERDICT_LOCKED_CONTRACTS`), an offset, and no update id.
- **Offsets:** a completion's offset is its transaction's offset. `beginExclusive` is exclusive. A list ends once nothing arrives for its idle time (`stream_idle_timeout_ms`, about 0.6 s by default). Asking past the ledger end answers 400 `OFFSET_AFTER_LEDGER_END`.
- **Retention:** nothing is pruned, so every completion stays readable. A command id is deduplicated only for its deduplication period.

So the call log can learn a late rejection's reason only from completions, read as JSON. No gRPC Ledger API client is needed.

## Traffic, 2026-12-02

### F27. E8, partly: the cost of each envelope

On the `tokens` network of the token example, an SV and three validators, after the registry app's transactions.

- **Fee settings.** The local Scan's `GET /api/scan/v1/dso`, at `amulet_rules.contract.payload.configSchedule.initialValue.decentralizedSynchronizer.fees`: burst 400,000 bytes per 1,200 s, `extraTrafficPrice` 16.67, `readVsWriteScalingFactor` 4, `minTopupAmount` 200,000. These are Splice 0.10.3's defaults (F28).
- **Paid costs.** `paidTrafficCost` on each account's transactions, read through `/v2/updates` with the account's own filter: accepting a mint offer 3,761 to 3,767 bytes, a transfer to another validator 6,778 to 6,802, a burn request 4,247, and accepting, rejecting, or withdrawing a transfer 4,256 to 4,287.
- **Each envelope.** `SequencerTrafficInspectionService.GetTrafficSummaries` on the SV's sequencer admin API, called with the transactions' record times, returned one summary per time, and its envelopes add up to the paid cost:

| Transaction | Envelopes, bytes | Total, equal to `paidTrafficCost` |
| --- | --- | --- |
| alice accepts a mint offer | 1,080, 146, 2,536 (one view) | 3,762 |
| alice sends 25 to carol | 1,446, 146, 3,014, 2,184 (two views) | 6,790 |
| carol accepts it | 1,179, 146, 2,962 (one view) | 4,287 |

So a transaction's record time is the sequencing time of its confirmation request, and the cost of each envelope is available without reading logs. Not checked yet: whether a validator that runs out of traffic is refused locally, and the synchronizer's dynamic parameters themselves.

### F28. The formula, who pays, and where the parameters live

Read on 2026-12-02 in `digital-asset/canton` tag `v3.7.4` and `canton-network/splice` tag `0.10.3`. Splice 0.10.3 vendors Canton 3.7.2-SNAPSHOT sources but pins 3.7.4 images. The two copies of `EventCostCalculator` differ, so the formula below is 3.7.4's.

- **Cost of a submission** (`EventCostCalculator.scala`): `base_event_cost` plus, per envelope, `size + floor(size × R × factor / 10000)`. `size` is the uncompressed `ClosedUncompressedEnvelope` bytes, without the recipients and signatures. `R` counts every recipient across the recipient tree, and a group counts its resolved members (`GroupAddressResolver.scala`): the mediator group its active and passive mediators. Up to protocol version 37, identical envelopes count once. The docs' traffic FAQ logs a 2,509-byte envelope to two participants with a read cost of 2, and a 137-byte one to three recipients with 0, which matches the truncation.
- **Who pays** (`SequencerRateLimitManagerImpl.scala`): participants and mediators, not sequencers. With `free_confirmation_responses`, a participant's submission to mediators only is free (`SubmissionRequestType.scala`). Splice's SV app turns it on by default (`SvAppConfig.scala`), since Splice 0.5.11 per its release notes. SV participants and mediators get unlimited extra traffic.
- **Base rate** (`TrafficConsumed.scala`): it refills at `burst / window` up to the burst amount, and is spent before extra traffic.
- **Splice's parameters** (`DecentralizedSynchronizer.daml`, `SvAppConfig.scala`): `SynchronizerFeesConfig` with the defaults in F27. `burstAmount` becomes `max_base_traffic_amount`, `burstWindow` its duration, the factor is copied, and `base_event_cost` is never set.
- **Price** (`AmuletRules.daml`): coin for traffic is `bytes / 1e6 × price / amuletPrice`, with the open round's `trafficPrice` when set, otherwise `extraTrafficPrice`.
- **Where to read them** (Scan's OpenAPI): `GET /v1/dso` for the fees and their schedule, the round's prices, the SVs, and each SV's mediator. Scan does not publish the dynamic synchronizer parameters.
- **A docs error.** The synchronizer traffic page computes 1,040,000 bytes for 1 MB to 10 recipients at factor 4. The formula gives 1,004,000, as the tokenomics page also says.

## Hosting, 2026-12-02

### F29. The hosting suite's first run: the procedure works, submissions need act-as

`npm run a0 -- --only e21,e22,hosting`, run 20261202-194028, on Splice 0.10.3 with Canton 3.7.4. The hosting suite (`e2e/hosting/hosting.qual.ts`) brought up three validators and read every mapping back with the topology read API on each host. Four of its seven tests passed, and the daemon log shows each change the seed made.

- **Adding hosts.** The seed's procedure took effect on all three participants: the owner, bank-a, proposes the whole mapping with `mustFullyAuthorize: false`, then each new host proposes the same one. Treasury ended up hosted by bank-a with submission, bank-b with confirmation, and bank-c with observation, at threshold 1. The step settles after each proposal, so the log does not say whose signature completed it.
- **Changing permissions and the threshold.** Every host to confirmation at threshold 2 was a plan of seed steps only, with no restart, and took effect within the test's 24 s.
- **Removing hosts.** Back to bank-a alone, at threshold 1, took effect with bank-a's proposal only, since the procedure proposes on the hosts the spec keeps. So the owner's signature alone removes other hosts and lowers the threshold here.
- **Reading on a confirmation host.** A user on bank-b with `readAs` treasury read as treasury there, with its own token.
- **Submitting needs act-as, whatever the user's admin rights.** Every submission as treasury, made as `ledger-api-user`, got 403 with code `NA` and "A security-sensitive error has been received". The seed allocated treasury without granting that user `CanActAs`, and `ParticipantAdmin` does not include it. The JSON Ledger API tutorial on docs.canton.network says the same ("Give the user rights to each party"). The seed now grants it when it allocates a party. Because of the 403, the run did not answer whether the node refuses a submission from a confirmation host, or at threshold 2, nor with which codes, nor which participants hold the party's transactions. The suite now grants act-as on bank-b first and fails if a refusal is an authorization error.
- **Adding a host to a party with contracts.** Not answered: no submission committed, so treasury had no contracts, and adding bank-b again took effect instead of being refused.

### F30. E21: a party on three participants

Run 20261202-205731 on `qual-a0`: a new party allocated on bank-a, then hosted on bank-b with Confirmation and on the SV's participant with Observation, threshold 1. Each proposal is `Authorize` with `mustFullyAuthorize: false`, and every participant answered with a proposal holding its one signature.

- **Signatures.** Adding two hosts took the same proposal on all three participants, the owner and each new host, about 18 s in all. The mapping was not in effect after the owner's alone, nor after bank-b's.
- **Packages.** While the SV's participant, an Observation host, had not vetted the hello package, every submission as the party was refused: `JSON_API_PACKAGE_SELECTION_FAILED`, "No synchronizer satisfies the vetting requirements". After uploading and vetting it there, the same submission committed. So every host needs the packages of the party's contracts, Observation hosts included.
- **Views.** Once committed, the party's transaction was held by all three participants, read by Sandtable's reader on each.
- **A Confirmation host.** bank-b granted a user act-as the party. Its submission was refused at once: `NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT`, HTTP 404.
- **Threshold 2.** Raising the threshold, with no host added, took the owner's proposal alone, and so did lowering it again. At threshold 2 the owner's submission was refused: `DECENTRALIZED_PARTY_CANNOT_SUBMIT`.
- **An unreachable threshold.** Threshold 3 with two hosts that confirm was refused by the owner's participant: `TOPOLOGY_CONFIRMING_THRESHOLD_CANNOT_BE_REACHED`, gRPC status 6.

So the seed's procedure, the owner then each new host, is what Canton needs, and a change that adds no host needs the owner alone (with F29: removing hosts too). Not done yet: B1's check that every host has the party's DARs, which PLAN lists and this finding shows is needed.

### F31. E22: a decentralized namespace and a party in it

Same run. The namespaces of bank-a's, bank-b's, and the SV's participants, threshold 2.

- **Definition.** Each owner proposing the same `DecentralizedNamespaceDefinition`, signed with its participant's own namespace key, defined it after all three had proposed. bank-a listed it by the id Sandtable computed from the owners (the algorithm in PLAN.md section 4).
- **A party in it.** Hosting a new party in the namespace, bank-a with Submission and the other two with Confirmation, threshold 1, took proposals on all three. At threshold 1 it issued a hello Token from bank-a.
- **Raising.** Every host to Confirmation and the threshold to 2 took bank-a's and bank-b's proposals: two owners, the namespace's threshold.
- **Confirming.** At threshold 2, alice's offer and bob's accept, each needing the party's confirmation, both committed. All three participants hold the accept.
- **Submitting.** With every host at Confirmation, a user with act-as the party on bank-a was refused: `NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT`.

### F32. E23: a transaction's envelopes, and members' traffic

Same run. The first attempt answered four of six questions and stopped on a decoding bug, since fixed: the sequencer reports the SV participant's purchased traffic as a count past what a JavaScript number holds exactly, which is how Splice gives it unlimited traffic. The second attempt (`--resume`) answered all six. Their numbers differ by a few bytes, because each attempt's party ids differ in length; the bullets give the first attempt's, then the second's where only it has them.

- **Parameters.** The synchronizer's topology states: 400,000 bytes free per 1,200 s, factor 4, base event cost 0, confirmation responses free, limits enforced. The physical id names protocol version 37, so identical envelopes count once. One mediator in the group.
- **A transaction with one informee on one participant** had 3 envelopes: 963 and 146 bytes without a view, and 1,506 with its one view. They add up to 2,615, which is the paid cost and the sequencer's total.
- **A transaction of a party hosted on bank-a and bank-b** had 970 and 146 bytes without a view, and 1,724 with its one view: 2,840, again the paid cost and the total. The view's envelope went to both hosts.
- **Every view the mediator saw was on exactly one envelope**, matched by its hash.
- **Sizes do not settle recipients.** At these sizes the read cost is 0 to 2 bytes, so 1,506 is 1,506 bytes to one recipient or 1,505 to two, and 1,724 is 1,723 to two or 1,722 to three. The formula is checked by Canton's own tests, not by these numbers (as T1's spec expected).
- **A transaction with informees on two validators**, issued on bank-a to bob on bank-b (second attempt): 1,043 and 146 bytes without a view, and 1,784 with its one view, to both: 2,973, the paid cost and the total.
- **Envelopes without a view.** The 146-byte one is the same in every transaction. The other grows with the informees: 963 for one party, 970 for the multi-hosted party, whose id is 2 characters longer, and 1,043 with bob as a second informee. The view envelope grew by 218 bytes with a second host, which is mostly the second recipient's encrypted key, the bytes per recipient T3 measures properly.
- **Members' traffic.** At the latest time the sequencer can state safely, every member's state is as of one time, the same for all. So a member's "last consumed cost" there is not its last event's, and it was 0 for both validators. Across the two-validators transaction, bank-a's base remainder fell by 2,195 against a paid cost of 2,973: the 778 between them is about 2.3 s of refill at 400,000 bytes per 1,200 s. bank-b's, the confirming participant's, did not change, but it was at the full allowance, which would also hide a charge refilled within the window. A read at the transaction's exact time would settle both; T1 shows balances over time from these reads, and each transaction's cost from the sequencer's summary.

### F33. The hosting suite's second run

Run 20261202-205731, `--resume`, on `qual-hosting`, with the fixes from F29 and the run before. Six of seven tests passed, which shows B1 on a live network:

- The seed hosted a new party on bank-a with Submission, bank-b with Confirmation, and bank-c with Observation, threshold 1, read back from every host.
- A user on bank-b with `readAs` the party read as it there.
- With act-as the party granted on bank-b, its submission was refused by the hosting: `NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT`.
- Every host to Confirmation at threshold 2 was a plan of seed steps only, with no restart, and a submission from bank-a was refused with the same code.
- Back to bank-a alone took effect, and the party submitted again.
- bank-b as a host again was refused by the seed, before any proposal, because the party now had contracts.

The one failure was the test's: it asked the privacy view as soon as the three hosts held the party's transaction, while the SV's participant had not reached its record time, and the view said "unknown" for the SV, as it should. The test now waits for the SV's cell to be decided.

Run 20261202-224258, with that wait, passed all seven tests in 4 minutes on the same network, and `stacks/splice-0.10.3.qualification.json` records hosting as qualified: B1's exit. Both refusals had the expected code, `NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT`.

### F34. The traffic suite's first run

Run 20261202-221859 on `qual-traffic`: the SV and two validators, Splice's default traffic parameters, protocol version 37. Four of six tests passed.

- **What a participant spends beyond its transactions, measured.** A burst of 12 Tokens from bank-a lowered its free allowance enough for its spending to be known. In the interval that held them, 13 s long, bank-a spent 35,563 bytes, the mediator's verdicts named 12 transactions of bank-a's, the sequencer charged 35,558 bytes for them, and 5 bytes were left. That is within the byte per message the refill's rounding allows, so the accounting holds on a live network.
- **Envelopes add up.** Both transactions' envelopes added up to the sequencer's charge, and every view was on one envelope: 1,031, 146, and 1,805 bytes for a Token from alice on bank-a to bob on bank-b, and 960, 146, and 1,751 for one of a party hosted on both validators.
- **The submitting participant's admin party is an informee.** The mediator named bank-a's admin party, whose id is bank-a's participant uid, among each view's informees. It has no party-to-participant mapping, so the suite's two size checks found its hosting unknown and failed. A party whose id is a participant's uid is now taken as hosted by that participant. With it, both view envelopes have a size for two recipients: 1,804 bytes for 1,805, and 1,750 for 1,751.

The second attempt (`--resume`, with that fix) passed all six tests, and `stacks/splice-0.10.3.qualification.json` records traffic as qualified. The two transactions cost 2,979 bytes (1,031, 146, and 1,802) and 2,860 (960, 146, and 1,754), and the paid traffic cost on the submitter's transaction equalled the sequencer's charge both times. The burst spanned two intervals: in the first bank-a's allowance had been full, so its spending was unknown, with 6 transactions of 17,689 bytes; in the second bank-a spent 23,711 bytes, 8 transactions cost 23,709, and 2 were left.

## First guesses that the experiments will replace

This table is the first guess from before any run. F9 has what replaced it.

| Service | Memory limit |
| --- | --- |
| SV `participant` | 1536 MB |
| SV `sequencer-mediator` | 1280 MB |
| SV `scan`, `sv-app` | 1024 MB each |
| SV `validator` | 768 MB |
| Validator `participant` | 1536 MB |
| Validator `validator` | 768 MB |
| Uplink | 64 MB |

JVM options: G1, maximum heap 70% of the limit, initial heap 20%, four threads. Postgres `max_connections` is 500 for the sv unit and 300 for a validator.

As limits, the sv unit adds up to 5.6 GB and a validator to 2.4 GB. That is above the plan's budget for the sv unit, so E1 and E10 have to show how far actual use is below the limits, and how low the limits can go.
