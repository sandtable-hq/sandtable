# Sandtable: build plan

Named Sandtable on 2026-12-01. It was Canton Workbench until then.

Status: v7, approved by the maintainer on 2026-12-02. Supersedes v6. Milestone W, workflows, was approved by the maintainer on 2026-12-03 as the next milestone (section 18).

**Reading the tags.** `[V]` means verified in this pass. Appendix A says how. `[M0]` means not verified yet: the M0 spike must prove it before anything depends on it. `[A0]` means not verified yet: an experiment of phase A0 must prove it before milestone A builds on it. Untagged statements are design decisions.

## What changed in v7

v7 sets what comes after milestone A, in the order the maintainer chose: a party hosted on several validators, namespaces that several validators own, traffic that reproduces how the synchronizer charges, and external parties.

1. **Milestone B, party hosting and namespaces** (sections 4 and 18). A party can be hosted on several validators, each with its own permission, under a confirmation threshold, and it can belong to a namespace that several validators own. Both are declared in the spec and created with the network.
2. **Traffic reproduces the sequencer's formula** (sections 4, 14, and 17). M5 computes the cost of every envelope with Canton's own formula, checks it byte for byte against the local sequencer, projects each transaction onto MainNet's parameters and size, and prices it. A qualification suite and a dated snapshot of MainNet's parameters keep both current.
3. **External parties become milestone X** (section 18). They are how a party with a threshold above 1 submits.
4. **Order** (decision 34). A, then B, M5, and X, then M4 and M6.
5. **Corrections** (section 4). Confirmation responses are free on Splice networks, and the MainNet fee values v6 quoted are the docs' example output, not confirmed live values.

## What changed in v6

v6 changes what an app is. In v5 an app was an example that Sandtable hosted: a static UI behind Sandtable's gateway, with a guide. In v6 an app is a named part of the network: the validators that run it, with the parties, users, and DARs it declares on them, written in a spec of its own that can live in the app's repository. A network is composed of app specs and the nodes that belong to no app. The person brings the app's UI and backend and runs them their own way. Sandtable gives them the endpoints, grouped by app, and shows the network app by app.

1. **App specs** (sections 10.1 and 18). The network's `sandtable.json` names the one synchronizer, lists app specs by path or URL, and declares the nodes that belong to no app. Every app targets the network's synchronizer, and names are unique across all the files.
2. **Apps on the network view** (section 6.8). An app is drawn as a named group around its validators. The view pans and zooms.
3. **Every screen by app** (section 18). An app filter applies to every screen, and Connect groups the endpoints by app.
4. **Sandtable no longer hosts apps** (sections 12, 13, and 18). The app gateway, examples, `sandtable open` with URLs and recent examples, guides, and the review step are removed. The CIP-103 wallet stays, for the dApps a person brings.

## What changed in v5

v5 makes apps and examples Sandtable's main offering. Anyone can open an app or an example, kept in its own repository or given as one config file, and have it running on a local network they can see through: the example's own UI connected to its validators, a guide that walks through it, and every transaction, contract, and party view one click away. Nobody edits Sandtable to do it.

1. **Milestone A, apps and examples, comes after M3 and before synchronizers and traffic** (section 18). It opens with experiments, then builds the connection contract, apps declared in the spec, an app gateway, opening examples from a folder or a URL, and the views that explain what an example does.
2. **An app's UI never holds a ledger token** (sections 12 and 18). Sandtable serves it on its own origin and proxies its ledger calls with tokens for the users the app declares.
3. **Examples are code** (section 12). Nothing an example brings runs before the person reviews it.

## What changed in v4

v4 changes how nodes run by default. The spike measured the v3 design on the reference machine and found that one Java process per component costs 2.4 GB per validator, so one validator fills a laptop. It then ran upstream's own layout, where nodes share Java processes, and got an SV and ten real validators into 6.9 GB.

1. **Nodes share processes by default** (sections 3 and 6). A validator is a block of configuration in two shared processes. It is still a real participant with a real Splice validator app.
2. **Units and layouts are separate ideas** (sections 6 and 9). A unit kind says what a node needs. A layout decides which processes run it. The one-process-per-component design of v3 is kept as the isolated layout, proven by the spike, for later.
3. **Changing the set of nodes restarts the shared processes** (sections 6.2, 6.7, and 7). Changes are batched into one restart, validated first, and rolled back if the processes do not come back.
4. **Tokens are required from the start** (section 6.6). The shared layout uses upstream's settings, where every Ledger API request needs a token.
5. **M0 is mostly done** (section 18). What remains is re-targeted at the shared layout.

What v3 introduced still stands: hardware as a design input, the lifecycle model with plans and approvals, the collection contract, narrower claims on reproducibility and traffic, workstreams by dependency, and a smaller first release. Appendix B lists both reviews of the plan.

## Contents

1. What we are building
2. Principles
3. Reference hardware and budgets
4. Upstream ground truth
5. Existing tools
6. Network model
7. Lifecycle model
8. Collection contract
9. Architecture
10. Model
11. Dependencies and toolchain
12. Security
13. Repository layout
14. Feature to data source map
15. Reproducibility
16. Stack qualification and upgrades
17. Traffic methodology
18. Milestones
19. Workstreams
20. Risks
21. Decisions
22. Questions for the maintainer

Appendix A: evidence log. Appendix B: how the external review was handled.

## 1. What we are building

A local development environment for Canton Network applications with a UI on top. A developer describes a network in one file, brings it up on the real Splice and Canton images, adds and removes nodes while it runs, and inspects what a Canton app developer needs to understand:

1. **Network**: run validators and synchronizers in different setups, reproducibly. Add, stop, and remove nodes from the UI.
2. **Topology**: topology transactions per synchronizer and per validator, party hosting, package vetting.
3. **Ledger**: transactions and active contracts as projected to a party or a validator, with transaction trees.
4. **Permissions**: parties, users, and rights per validator.
5. **Deploy**: upload DARs, run scripts, submit commands.
6. **Traffic**: measure and estimate synchronizer traffic per transaction and per node.
7. **Apps**: describe each app as a part of the network, its validators, parties, users, and DARs, in a spec kept with the app. Compose a network from several apps, connect each app's own UI and backend to its endpoints, and see the network app by app, and how the apps interact. This is the main offering: visibility into everything, and integration without editing Sandtable or hosting the app in it.

It ships as a local daemon with a web UI and a CLI over the same API, and later as a macOS desktop app.

### First release

Reliable lifecycle, DAR upload, basic command submission, ledger inspection, and read-only topology and vetting views. That is milestones M0 to M2. Everything else builds on it.

### Non-goals for v1

- Simulating Canton. Every behavior shown comes from real nodes.
- Production or DevNet node operations. Attaching read-only to a remote validator is a later extension.
- Replacing the Splice wallet, Scan, or SV UIs. We link to them.
- More than one SV per network, and more than one running network at a time.
- Moving a running network to another stack in place. A stack change means a new network.
- Windows and Linux desktop builds. The daemon and web UI should run there anyway.

## 2. Principles

1. **Real infrastructure, thin orchestration.** We run upstream compose files and images unmodified and call upstream APIs. We do not fork or patch Splice or Canton.
2. **A node is configuration. A layout decides processes.** Every node is one self-contained description of what it needs. How nodes map to processes is a separate choice, and the default shares processes, because that is what fits ten validators on a laptop.
3. **Spec defines, intent runs, state remembers.** What exists is in a committed spec. What should be running is explicit intent. What happened is in a journal.
4. **Nothing destructive without an approved plan.** No path, including a hand edit of the spec, deletes data without an approval recorded for that exact step.
5. **The node is the store.** Our indexes are caches. A failed or late read is shown as unknown, never as absent.
6. **Modules behind interfaces.** Node kinds, layouts, and features are self-contained folders. The core knows nothing about any specific one.
7. **Few dependencies.** Only large, long-established libraries, and only where needed. Everything else is a small in-house module.
8. **Version changes are data.** A stack is a manifest, and a stack is supported only for the capabilities it has been qualified for.
9. **Headless first.** Every capability works from the CLI and the daemon API before it gets a screen.
10. **Evidence over memory.** Claims about upstream are tagged verified or unverified, and unverified claims carry no weight until an experiment proves them.

## 3. Reference hardware and budgets

### The machine this must run on

| Item | Value |
| --- | --- |
| Reference machine | Apple M1 Pro, 10 cores, 16 GB RAM, about 25 GB free disk at the time of writing `[V]` |
| Container runtime | Docker Desktop, Docker client 29.7.2, Compose 5.3.1 `[V]` |
| Docker VM memory | 7.65 GiB `[V]` |
| Node | 22.18.0 `[V]` |

The target: an SV and ten validators on this machine without exhausting it.

### What upstream assumes

| Source | Numbers |
| --- | --- |
| Validator bundle defaults | Participant limit 20 GB and validator app limit 8 GB. JVM heap is 75% of the limit, initial and maximum `[V]` |
| SV bundle | Five JVM services. No memory limits and no JVM options in the compose file `[V]` |
| Upstream LocalNet | Every Canton node in one `canton` container limited to 4 GB, every Splice app in one `splice` container limited to 3 GB, each with a 2560 MB heap, plus Postgres at 2 GB `[V]` |
| Postgres | `max_connections=8000` in both bundles, 1000 in LocalNet. LocalNet gives every node a pool of 32 connections `[V]` |

### What the spike measured

All at idle on the reference machine `[V]`. Details and commands are in `docs/spike-findings.md`, F8 to F13.

| | One process per component | Shared processes |
| --- | --- | --- |
| SV and 1 validator | About 6.8 GB | 5.1 GB, with upstream's heap sizes |
| SV and 3 validators | About 11.6 GB by addition | 4.7 GB, with heaps sized from the node count |
| SV and 6 validators | About 18.8 GB by addition | 6.8 GB |
| SV and 10 validators | About 28 GB by addition | 6.9 GB with heaps tightened (E11). 6.3 GB with smaller database pools as well (E14) |
| Each added validator | 2.1 to 2.4 GB | 0.2 to 0.35 GB |
| Restart until every node is ready | About 60 seconds for the SV, about 150 for a validator | 100 seconds with three validators, 58 with six, 95 with ten |
| Cold start of the SV | 215 to 230 seconds | 135 seconds |
| Images on disk | 2.6 GB | Not measured separately. The images share most layers |

Why the two columns differ so much: after a collection, a Canton or Splice JVM holds a live heap of only 110 to 230 MB, next to 200 to 340 MB of class metadata and further fixed overhead. A JVM costs 0.7 to 1.1 GB however small its heap is made, and limits 40% lower got containers killed. The cost of a validator is the number of Java processes, not what the validator does.

In shared processes, an added validator costs about 100 MB of live heap in the Canton process, almost nothing in the Splice process, and about 135 MB in Postgres with upstream's pool size.

### Memory model

For pre-flight in the shared layout, the estimate is 4.2 GB for the SV and the shared overhead, plus 0.3 GB per validator. That is slightly above what was measured: 4.7 GB for the SV and three validators, and 6.9 GB for the SV and ten. Sandtable sizes the Canton process's heap from the number of nodes, about 100 MB of live heap per participant with room to collect, and gives each added node a smaller connection pool than upstream's 32. Pools of 12 for a participant and 8 for a validator app worked with ten validators `[V]`.

### Pre-flight

Before any operation that starts containers, the runtime driver checks: Docker reachable, Compose at or above the stack's minimum, VM memory against the estimate for the target network, free disk, and free host ports. It refuses with numbers, or warns, according to a setting.

## 4. Upstream ground truth

Sources: `canton-network/splice` at tag `0.10.3`, directory `cluster/compose`, and docs.canton.network, both read on 2026-11-30.

### Versions `[V]`

| Network | Splice | Canton | Daml SDK |
| --- | --- | --- | --- |
| MainNet | 0.10.1 | 3.7.2 | 3.7.1 |
| TestNet | 0.10.2 | 3.7.3 | 3.7.1 |
| DevNet | 0.10.3 | 3.7.4 | 3.7.3 |

dpm is 1.1.3 on all three. The pairings come from `/shared/version-compatibility-dashboard` in the docs. Images are published for AMD64 and ARM64.

### Release artifacts

`<version>_splice-node.tar.gz` and `<version>_openapi.tar.gz` on the `digital-asset/decentralized-canton-sync` releases page `[V]`. The node bundle is 913 MB `[V]`. A unit needs 29 small files from it, 68 KB in total, and the same files are in the git tree at the release tag. So Sandtable fetches those files from the tag and pins each by checksum in the stack manifest. It does not download the bundle.

Image sizes from the registry, compressed, for ARM64 `[V]`: `canton-participant` and `canton-domain` 623 MB each, `validator-app`, `scan-app`, and `sv-app` 1221 MB each, the web UIs under 10 MB each. They share most layers: every Splice image a network needs is 1.55 GB of unique layers in total.

### Validator compose `[V]`

| Aspect | Fact |
| --- | --- |
| Project and network | Project name `splice-validator`, one declared network `splice_validator`. Every long-running service joins `${DOCKER_NETWORK:-splice_validator}`. The one-shot helper names no network, so Compose also creates a `default` network for it |
| Services | `postgres-splice`, `participant`, `validator`, `wallet-web-ui`, `ans-web-ui`, `nginx`, and a one-shot `chown` helper |
| Host ports | Only nginx: `${HOST_BIND_IP:-127.0.0.1}:80:8080`. nginx routes by host name (`wallet.localhost`, `ans.localhost`, `json-ledger-api.localhost`, `grpc-ledger-api.localhost`). The participant Admin API is not routed |
| Container ports | Participant: 5001 Ledger gRPC, 5002 Admin gRPC, 7575 JSON Ledger API. Validator app: 5003 |
| Restart | `restart: always` on participant, validator, nginx |
| Optional files | `start.sh` assembles the file list: `compose-disable-auth.yaml` unless auth is on, `compose-trust-single.yaml` for a single trusted SV, `compose-local-compose-sv.yaml` for a local SV, `compose-traffic-topups.yaml` always, and others for the wallet gateway, identity restore, and Admin API auth |
| Environment | `start.sh` exports `ONBOARDING_SECRET`, `SPONSOR_SV_ADDRESS`, `SCAN_ADDRESS`, `SEQUENCER_ADDRESS`, `MIGRATION_ID`, `PARTY_HINT`, `PARTICIPANT_IDENTIFIER`, `PARTICIPANT_DB_NAME`, `ENABLE_PARTICIPANT_DB_CONFLICT_CHECK`, `IMAGE_TAG`, `HOST_BIND_IP`, and six UI name variables it reads from Scan. Defaults live in `.env` |
| Local SV link | `start.sh -l` sets Scan to `http://scan:5012` and the sponsor to `http://sv-app:5014`, and attaches `participant` and `validator` to the external network `splice-sv_splice-sv-public` |
| Auth when disabled | Participant Ledger API accepts HS256 tokens signed with `unsafe`, and also has a wildcard service. Upstream's comment: unauthenticated requests keep full access. Participant Admin API auth is off |
| Traffic top-up | Target throughput 20000 and minimum interval 1 minute by default |

### SV compose `[V]`

| Aspect | Fact |
| --- | --- |
| Project and networks | Project name `splice-sv`, networks `splice-sv-private` and `splice-sv-public` |
| Services | `postgres-splice-sv`, `sequencer-mediator`, `participant`, `validator`, `scan`, `sv-app`, three web UIs, `nginx` |
| On the public network | `sequencer-mediator`, `scan`, `sv-app`. Everything else is private only |
| Founding | `SPLICE_APP_SV_ONBOARDING_TYPE=found-dso` and DevNet mode on. It is a standalone single-SV network |
| Advertised addresses | Sequencer `http://sequencer-mediator:5008`, Scan `http://scan:5012` |
| Host ports | Only nginx: `127.0.0.1:8080:8080`, routing `sv.localhost`, `scan.localhost`, `wallet.localhost` |
| Auth | Participant Ledger API and Admin API auth services are empty |
| Startup | `start.sh -w` waits up to 700 seconds. Its comment says the image healthcheck start period is 10 minutes |

### Upstream LocalNet `[V]`

- One `canton` container for all participants, the sequencer, and the mediator. One `splice` container for all apps. Fixed container names. One network.
- The second synchronizer (`multi-sync` profile) uses a `reference` sequencer and a mediator defined in the same Canton process. A console script bootstraps it with `bootstrap.synchronizer`, connects participants with `connect_local`, and then proposes a `SynchronizerTrustCertificate` carrying the feature flag `EnableMultiSynchronizer` on every synchronizer each participant is connected to.
- Validator party hints must have the form `<company>-<role>-<number>`.
- Its health check calls `/api/validator/readyz`, `/api/scan/readyz`, and `/api/sv/readyz`.
- Its top-level configuration for each process includes one file per role, and a role that is switched off leaves its include empty. That is the slot the shared layout uses.
- Its SV advertises Scan as `http://localhost:5012` and the sequencer as `http://canton:5008`, and accepts two preset onboarding secrets from the environment.
- Its participants require a token on every Ledger API request, and its container names are fixed.
- The SV config reads optional founding parameters from the environment, including tick duration, round-zero duration, initial amulet price, and holding fee. Whether the SV bundle's image reads the same names is `[M0]`.

### APIs `[V]`

- **JSON Ledger API 3.7.5.** Paged reads exist next to the streams: `/v2/updates/get-updates-page` and `/v2/state/active-contracts-page`. Also `/v2/updates/update-by-id`, `/v2/updates/update-by-offset`, `/v2/state/ledger-end`, `/v2/state/latest-pruned-offsets`, `/v2/state/connected-synchronizers`, `/v2/package-vetting/list`, `/v2/package-vetting/update`, `/v2/dars` with `vetAllPackages` and `synchronizerId`, `/v2/parties`, `/v2/users/{id}/rights`, `/v2/interactive-submission/prepare`, `/v2/commands/command-completions` (the older `/v2/commands/completions` is deprecated), `/v2/commands/submit-and-wait-for-reassignment`, and `/v2/state/convert-record-time-to-offset`. That last one fails with one error when the record time is before the participant's connection or pruned, and with another when it has not been observed yet. These facts are from the 3.7.5 document. The pinned stack runs Canton 3.7.4, so M0 re-reads them from that stack's own OpenAPI bundle.
- **User rights.** `CanActAs`, `CanActAsAnyParty`, `CanReadAs`, `CanReadAsAnyParty`, `CanExecuteAs`, `CanExecuteAsAnyParty`, `ParticipantAdmin`, `IdentityProviderAdmin`.
- **Transactions** carry `updateId` (described only as assigned by the server and useful for correlating logs), `offset`, `synchronizerId`, `recordTime`, and `paidTrafficCost`, which is the cost this participant paid for the confirmation request. It is unset for transactions another participant initiated, and in a read filtered for a party that did not submit. A topology update carries its effective time as record time, not its sequencing time.
- **Offset checkpoints** carry an offset and the record time per synchronizer.
- **Active contracts.** After a snapshot, clients should continue from the snapshot's offset on the update stream.
- **Party allocation** takes a hint, an optional user to receive act-as rights, and a synchronizer id that is needed when the participant is connected to more than one.
- **Admin API** is gRPC only. Relevant services: `TopologyManagerReadService` (list calls per mapping kind and store), `TopologyManagerWriteService`, `PackageService`, `SynchronizerConnectivityService`, `TrafficControlService`, `ParticipantInspectionService`, and status services. The protos for the pinned version ship inside the `canton` image at `/app/protobuf`, 152 files `[V]`, so Sandtable loads them from the image of the stack it runs.
- **Splice HTTP APIs.** `*-external` specs aim for backward compatibility. `*-internal` specs can change without notice.

### Traffic `[V]`

- **Who pays.** The sender of each submission to the sequencer pays for it. Participants and mediators are charged, sequencers are not, and SV participants and mediators have unlimited traffic. A transaction costs its submitter the confirmation request. Confirmation responses are free on Splice networks: the SV app sets the synchronizer's `free_confirmation_responses` by default since Splice 0.5.11. ACS commitments and topology transactions are charged, and built-in workflows such as reward collection and top-ups spend traffic too.
- **The formula** (Canton 3.7.4, `EventCostCalculator`). A submission costs `base_event_cost` plus, for each envelope, `size + floor(size × R × read_vs_write_scaling_factor / 10000)`. `size` is the envelope's uncompressed payload. `R` counts its recipients, a group such as the mediator group counted as its members. The sequencer computes it with the topology at sequencing time. Up to protocol version 37, identical envelopes are counted once.
- **What a confirmation request holds.** An informee message to the mediator group, an envelope per view with the view encrypted and its key encrypted for each recipient participant, and root hash messages. Each informee participant adds recipients and encrypted keys.
- **Free and paid traffic.** The base rate refills up to a burst amount over a window and is spent first. Extra traffic is bought in Canton Coin at `bytes / 1e6 × price / amuletPrice`, where the price is the open mining round's `trafficPrice` when set, otherwise `extraTrafficPrice`.
- **Parameters.** `AmuletRules` holds `decentralizedSynchronizer.fees` and its scheduled changes, and the SV apps write them into the synchronizer's dynamic parameters. Splice 0.10.3's defaults, which a local network runs: burst 400,000 bytes per 20 minutes, 16.67 USD per MB, minimum top-up 200,000 bytes, factor 4. Splice never sets `base_event_cost`, so it is 0. The docs show 60 USD per MB for MainNet as example output. The live MainNet values are not confirmed `[M0]`.
- **Where to read them.** Scan `GET /v1/dso`: the fees and their schedule under `amulet_rules`, `amuletPrice` and `trafficPrice` on `latest_mining_round`, the SVs in `dso_rules`, and each SV's mediator in `sv_node_states`. Scan does not publish the synchronizer's dynamic parameters, so MainNet's protocol version, `base_event_cost`, and `free_confirmation_responses` are assumptions `[M0]`.
- **What nodes report.** `paidTrafficCost` on the submitter's completion and transaction, for the confirmation request only. `TrafficControlService` for a participant's balances. The sequencer's `SequencerTrafficInspectionService.GetTrafficSummaries` gives each envelope's cost for a sequencing time; a transaction's record time is that time, and the envelopes add up to `paidTrafficCost` (checked live, F27 in the spike findings). Scan `traffic-status` per member, and Scan `/v0/events` with traffic summaries where an SV records them.
- The prepare-time cost estimate is documented as usually within about 10% for one transaction under listed conditions, and request amplification is excluded.

### Parties and namespaces `[V]`

- **Hosting.** A party-to-participant mapping lists the participants that host a party, each with a permission, and a confirmation threshold. Submission includes Confirmation, which includes Observation. The party's owner and every new host sign it. The pinned Admin API has `TopologyManagerWriteService.Authorize`, which proposes a mapping or co-signs one by its hash.
- **Threshold.** The mediator needs confirmations from that many hosts with Submission or Confirmation. With threshold 1, one host can submit and the others confirm as well. A local party with a threshold above 1 cannot submit: the Ledger API refuses with `DECENTRALIZED_PARTY_CANNOT_SUBMIT`. Such a party acts through contracts created while its threshold was 1, as the DSO party does, or as an external party that signs its own transactions. Since Canton 3.7.3 a change is refused if the hosts with Submission or Confirmation cannot reach the threshold.
- **A new host for a party that has contracts** is party replication: the contracts are exported and imported while the new host is disconnected. Hosting declared before the party has contracts needs none of it.
- **Decentralized namespaces.** Each owner participant generates a namespace key (`VaultService.GenerateSigningKey`) and publishes a delegation for it. Every owner publishes the same `DecentralizedNamespaceDefinition`: creating it needs all owners, changing it a threshold. Its id is a SHA-256 over the sorted owner namespaces, by an algorithm the docs give. A party `prefix::<namespace>` is then hosted with signatures from a threshold of owners and from each host. The DSO party lives in one.
- **External parties.** `GenerateExternalPartyTopology` takes the other confirming participants, the observing ones, and a threshold, and `AllocateExternalParty` takes the topology transactions with the party's signature. They submit through interactive submission: prepare, sign, execute.

## 5. Existing tools

Surveyed from public repos and pages. None was run.

| Tool | What it is | Topology | Container layout | Notes |
| --- | --- | --- | --- | --- |
| Canton Builder Tool (`canton-network-devs/Canton-Builder-Tool`, Canton Foundation DevRel) | Bash CLI with `validator add/start/stop/rm` | Built-in sv, app-provider, app-user, plus named validators added and removed at runtime | Built-ins in LocalNet's shared `canton` and `splice` containers. Each added validator is its own Compose project from the bundle's validator compose plus an overlay | No LICENSE file. Example config pins Splice 0.6.11. No synchronizer commands. No UI of its own |
| `peacefulstudio/canton-localnet` | Go CLI and test fixtures | One SV plus up to four validators in fixed slots | Shared JVMs, vendored Splice modules | Apache-2.0. Splice 0.10.3. Changes need a restart |
| `BootNodeDev/canton-barebones` | Node CLI over unmodified LocalNet | SV plus the two upstream slots | Shared containers | Apache-2.0. Splice 0.10.2 |
| Canton DevKit (Bit Dynamics) | Local network with a web dashboard | Two participants and one SV, as described | Unknown | DAR upload, contract and transaction browsing, snapshot and restore. No public repo found |

What we take from this:

- The Builder Tool is built on adding a validator to a running local network as its own Compose project from the official bundle. We adopt that pattern and prove it ourselves in E2.
- We do not depend on any of these tools. All are small and recent, which the dependency policy rules out. The Builder Tool has no license, so its code cannot be copied.
- By our reading of its overlay, the Builder Tool attaches every added validator to one shared network. Section 6.4 explains why we do not copy that part.
- Canton DevKit is the closest product. Nothing found suggests configurable topology, topology and vetting views, a privacy view, or traffic estimation.

## 6. Network model

### 6.1 Units, hosts, and layouts

A **unit** is one node of the network as the spec names it: an sv, a validator, a synchronizer. A **host** is a process that runs units. A **layout** decides which hosts exist and where each unit runs.

A unit kind knows nothing about containers. It says what the node needs: configuration for a Canton node, configuration for a Splice app, databases, ports, and the steps that make it join or leave. A layout turns what all units need into Compose projects.

| Unit kind | What it contributes | Based on |
| --- | --- | --- |
| `sv` | The SV's participant, sequencer, and mediator. The SV app, Scan, and the SV's own validator app | Upstream LocalNet's `sv` role files, unmodified `[V]` |
| `validator` | One participant, one Splice validator app, two databases | About 25 generated lines, modeled on upstream's `app-user` role files `[V]` |
| `synchronizer` | A sequencer, a mediator, and a one-shot bootstrap | Modeled on upstream's second synchronizer. M4 `[M0]` |

| Layout | Hosts | Each added validator | Status |
| --- | --- | --- | --- |
| `shared` | One Canton process for every Canton node, one Splice process for every Splice app, one Postgres | 0.2 to 0.35 GB | The default. Run with ten validators `[V]` |
| `isolated` | Every unit is its own Compose project, with one process per component | 2.1 to 2.4 GB | Works `[V]`. An option for later, section 6.4 |

Validation in v1: exactly one `sv` unit, and every validator is on its synchronizer.

### 6.2 The shared layout

The shared layout is upstream LocalNet at the pinned tag, plus generated configuration for the validators.

**Used unmodified:** upstream's compose file, its resource constraints file, its env files, its base configuration for both processes, and its `sv` role.

**Switched off:** upstream's two validator roles, `app-provider` and `app-user`, through upstream's own profile variables. Every validator is generated the same way, so none is special. With both roles off and every validator generated, an SV and three validators came up from one description `[V]`.

**Generated, per network:**

```
.sandtable/<network>/
  overlay.yaml              container names, restart policy, ports, mounts, heap sizes, secrets. Owner-only
  config/<hash>/
    canton/app.conf         one participant block per validator
    canton/app-auth.conf
    splice/app.conf         one validator app block per validator
    splice/app-auth.conf
  effective.json            output of `docker compose config`, the merged result. Owner-only
  state.json                port blocks, issued secrets, and the configuration that last became ready
```

The node configuration lives in a directory named after a hash of its content, and that path is what the overlay mounts. Compose cannot see a change inside a mounted file, but it sees a changed mount path. So the shared hosts are recreated exactly when the configuration changes, and never otherwise `[V]`. The directory of the configuration that last became ready is kept, which is what a rollback mounts.

The variables Compose reads are passed by the driver, not written to a file: the upstream directory, the image tag, the network name, the profile switches, and two that upstream's compose file requires to be set.

Upstream's top-level configuration already includes a file per role. The generated files are mounted at the path of the `app-user` role's include, which is empty once that role is off `[V]`. So upstream's configuration stays untouched and still reads ours.

One validator in the Canton process is this, and its block in the Splice process is about as long:

```
canton.participants.bank-a = ${_participant} {
  storage.config.properties.databaseName = "participant-bank-a"
  storage.parameters.max-connections = 12
  http-ledger-api.port = 20175
  admin-api.port = 20102
  ledger-api.port = 20101
  monitoring.http-health-server.port = 20100
  monitoring.grpc-health-server.port = 20161
}
```

`_participant` is upstream's own base block. We set only what differs per node.

**Applying a change.** Any change to the set of nodes goes through the same steps:

1. Render the new configuration.
2. Validate it: names, party hint format, port and database uniqueness, and the unit rules on the merged Compose config.
3. Make sure Postgres runs, and create the new nodes' databases inside it. Postgres itself is never restarted for a change to the set of nodes `[V]`.
4. Restart the shared hosts with the new configuration.
5. Wait for every node to be ready, within a deadline.
6. If they are not, mount the configuration that last became ready, restart again, and report the change as failed.

One plan is one restart, however many units it adds or removes.

**Onboarding.** A validator needs an onboarding secret from a running SV. A network's first start therefore has two phases: the SV, then the validators. Later additions need one restart. Secrets are kept in state and never changed once issued, because a changed value makes Compose recreate the container. They reach the Splice process as variables, so no mounted file holds one. Upstream's SV configuration also accepts two preset secrets from the environment, which may allow a one-phase start for small networks `[M0]`.

**What sharing costs.**

- Adding, parking, or removing a validator restarts the shared hosts. Every node is away for one to two minutes. Data is kept.
- One misconfigured node can stop all of them. In the spike, one invalid party hint made the whole Splice process exit `[V]`. This is why step 2 and step 6 exist.
- A single node cannot be stopped, limited, or killed alone. Section 6.7 says what replaces that.
- A unit here is configuration we write against upstream's config keys, which is more coupling than a Compose overlay. `stack-bump` diffs upstream's role files to catch changes.

**Names.** Upstream derives its validators' party hints from the Docker network name, and a hint must have the form `<organization>-<function>-<number>` `[V]`. We set every hint ourselves from the unit id. Upstream also fixes its container names, so the overlay renames them to `st-<network>-canton` and so on, which lets two networks exist on one machine `[V]`. Only one runs at a time on the reference machine, for memory.

### 6.3 What Compose does with an overlay `[V]`

Checked with `docker compose config` on Compose 5.3.1, and then in the live runs.

| Question | Result |
| --- | --- |
| Does `-p` give each project its own network, volume, and container names from the same upstream file? | Yes |
| What happens to a port added in a plain overlay? | It is appended to upstream's list |
| Does `ports: !override` replace the list? | Yes. `!override` is a YAML tag with no JSON form, so overlays are YAML. The spec stays JSON |
| Does a scalar such as `restart` override? | Yes |
| Does a map-form `environment` in the overlay override a list-form entry by name? | Yes, and multi-line entries are kept |
| Does adding `profiles` in the overlay switch a service off? | Yes |
| Does a volume in the overlay with a new target add a mount? | Yes. This is how generated configuration reaches the shared hosts |
| Is `use_service_name_alias: false` available? | No. The Compose reference documents it, and Compose 5.3.1 rejects it |

Three rules protect a running network from Compose itself:

- **Network and volume definitions are frozen for the life of a network.** Compose recreates a network or volume whose definition changed, labels included, and recreating a volume deletes its data. This comes from reading Compose's source and is confirmed on the installed version in E3. Before every `up` the driver compares the `networks` and `volumes` sections of the new merged config with the applied one, and any difference is a destructive step. Our labels go on services only.
- **The driver never passes a flag that answers a Compose prompt.**
- **The driver runs Compose with a minimal environment**, because the process environment overrides env files. Only the variables the layout sets on purpose are passed.

`stop` and `down` use the same file list with every profile enabled, as upstream's stop script does, so nothing started earlier is left behind. Images are verified, not overridden: after a pull the driver compares the pulled digests with the lock, and in frozen mode refuses on a mismatch.

### 6.4 The isolated layout

In the isolated layout every unit is its own Compose project built from upstream's SV and validator bundles plus one small overlay, with one process per component. The spike built and ran it `[V]`. It costs 2.4 GB per validator, so it is not the default. It remains the right choice for a node that must be stopped, limited in memory, or crashed on its own, and it is planned as an option per unit after the first release.

What the spike established for it:

- **The linking rule.** Every name a container resolves must have exactly one answer, by construction. Units built from the same upstream file have the same service names, and Compose registers a service name on every network the service joins. So units never share a Docker network.
- **Why upstream's own link fails.** Upstream attaches a validator's `participant` and `validator` to the SV's network. With two skeleton units linked that way, each resolved `participant` to both units' participants whenever the shared network's name sorted first, which upstream's does `[V]`.
- **Uplinks.** Each validator gets a small TCP proxy named `uplink-<unit>-<hub>`. On the validator's own network it answers to the SV's names. On the SV's network it forwards to the SV's containers by container name, and it looks those names up again at run time.
- **Evidence.** A real validator onboarded through its uplink and stayed connected after the SV was stopped and started, which changed the address of every SV container. With three skeleton validators next to it, all 45 name lookups made from inside the containers returned exactly the one expected address `[V]`.

Still open for this layout: two real validators working at once, which needs more memory than the reference machine gives Docker, and linking an isolated validator to an SV that runs in the shared layout. Upstream's shared SV advertises Scan as `localhost` `[V]`, so that link needs upstream's single-trusted-SV mode with pinned addresses `[M0]`.

### 6.5 Ports

Every host port binds to 127.0.0.1. Each unit gets a block of 100 ports from `runtime.portBase`. In the shared layout a node listens on the same port number inside the shared container, so the configuration and the endpoint are the same number. Each unit kind has an explicit offset table, and rendering fails if two entries collide.

| Offset | Endpoint |
| --- | --- |
| +00, +61 | Node health over HTTP and gRPC |
| +01, +02, +75 | Participant Ledger gRPC, Admin gRPC, JSON Ledger API |
| +03 | Validator app API |
| +08, +09, +07 | Sequencer public API, sequencer Admin API, mediator Admin API |
| +12, +14 | Scan, SV app |

Block assignments are recorded in the lock file, so endpoints are the same on every machine. A block stays assigned while state still knows a unit that uses it. `portBase` is validated: every block must stay below the operating system's ephemeral port range and away from ports that browsers refuse to open.

Upstream's wallet and SV web UIs are served by its nginx on its own ports. Wallet UIs for generated validators are not offered in the first release.

### 6.6 Auth

| Layout | Behavior | Status |
| --- | --- | --- |
| `shared` | Upstream LocalNet's settings. Every Ledger API request needs a token signed with `unsafe` for the configured audience. The user `ledger-api-user` is an admin on every participant | `[V]` |
| `isolated` | Upstream's bundle with auth disabled. A token identifies a user, and a request with no token has full access | `[V]` for the config |
| Keycloak | Upstream's auth-on path with a Keycloak add-on | Later |

So in the default layout, user rights are enforced from the first milestone. The Admin API has no auth in either layout and is published on loopback only. In every layout, every call Sandtable makes carries a token for an explicit user.

### 6.7 Lifecycle actions in the shared layout

| Action | Class | What happens | Effect on other units |
| --- | --- | --- | --- |
| Start the network | safe | `up`, in two phases the first time | None |
| Stop the network | disruptive | `stop`. Data kept | All stop |
| Add validators | disruptive | Onboarding secrets, new configuration, one restart of the shared hosts, seed | Every node is away for one to two minutes. Data kept |
| Park a validator | disruptive | It is left out of the next configuration. Its databases, secret, and port block are kept `[V]` | The same restart. About 170 seconds with ten validators |
| Bring a parked validator back | disruptive | It is included again, with the same identity `[V]` | The same restart. About 190 seconds |
| Take a validator offline | safe | Its participant is disconnected from its synchronizers through the Admin API. No restart | None. Whether the validator app reconnects it by itself is `[M0]` |
| Link or unlink a validator and a synchronizer | safe or disruptive | Admin API | None |
| Change settings | disruptive | New configuration, one restart | The same restart |
| Remove a validator | destructive | Refused until approved by id. Then one restart without it, its two databases are dropped, and its secret and port block are forgotten `[V]` | The same restart. Its license, topology transactions, and party hostings remain on the synchronizer, and the UI shows it as departed. Adding the same id again creates a new identity, so the SV then lists two licenses for that name `[V]` |
| Add a synchronizer | disruptive | New nodes in the Canton host, one restart, one-shot bootstrap. M4 | The same restart |
| Destroy the network | destructive | Everything is removed | All |

Several changes in one plan share one restart. The plan says so, with the expected time.

### 6.8 In the UI

A network view shows the SV, the validators, and their links, with observed status and which host each runs in. From it: add validators, park, bring back, take offline, remove, open a node's logs filtered from its host's log, copy endpoints and tokens. A memory estimate is shown before adding. Every change shows its plan first, including "this restarts the shared processes, every node is away for about ninety seconds". Adding synchronizers and drawing links arrive in M4.

From milestone A (v6), each app is drawn as a named group around its validators, and a validator that belongs to no app is drawn outside every group. Selecting a group opens the app's panel. The view pans and zooms with the wheel, a trackpad pinch, dragging, the keyboard, and buttons, and fits the network on request.

## 7. Lifecycle model

### 7.1 Three documents

| Document | File | Owner | Holds |
| --- | --- | --- | --- |
| Spec | `sandtable.json`, committed | The developer, edited by hand or through the UI and CLI | What exists: units, links, settings, seed |
| Lock | `sandtable.lock.json`, committed | Sandtable | Resolved inputs: stack manifest checksum, image digests, port blocks, DAR checksums |
| State | `.sandtable/<network>/state.json` and `journal.jsonl`, not committed | Sandtable | The network instance id, unit instances, run intent, resolved identities, issued secrets, seed results, operations |

State is plain files. `state.json` is replaced atomically. `journal.jsonl` is append-only and flushed before the step it records begins. Node's built-in SQLite is available without a dependency if this ever needs a database `[V]`.

A network is identified by an instance id generated when it is first created, not by its name. The id and the path of its state directory are in the labels of every container. Two checkouts of the same spec are therefore two networks. They cannot run at the same time, because they claim the same project names and ports, and the second is refused with that explanation.

### 7.2 Run intent

Whether a unit should be running is intent, held in state, not in the spec. It survives daemon restarts and Docker restarts.

| Verb | Meaning |
| --- | --- |
| `apply` | Converge to the spec. New units start. Run intent of existing units is not touched |
| `start`, `stop` | Change run intent of the named units, or all of them. In the shared layout, a stopped validator is parked: left out of the running configuration, with its databases kept |
| `offline`, `online` | A third intent for a validator, `offline`: its node keeps running, and its participant is disconnected from its synchronizers through the Admin API. No restart. After any restart of the shared hosts, an offline validator is disconnected again. The sv unit cannot go offline |
| `up` | `apply`, then `start` everything |
| `down` | `stop` everything. Data kept |
| `destroy` | Remove the network. Destructive |

### 7.3 Observed status

Status is derived from Docker and from the nodes each time it is asked for. It is cached, never stored as truth.

| Status | Meaning |
| --- | --- |
| absent | In the spec, nothing created yet |
| creating, joining, removing | An operation is in progress |
| running | Containers up and node probes pass |
| degraded | Containers up, a probe fails |
| stopped | Not running, and intent is stopped |
| interrupted | Not running, but intent is running. A crash, an out-of-memory kill, or a Docker restart |
| failed | An operation step failed and needs a retry or a decision |
| orphaned | Exists, but is no longer in the spec |
| stray | Running, but intent is stopped. Something other than Sandtable started it |
| unknown | Docker cannot be reached |

### 7.4 Plans and approvals

Every change, from any source, becomes a **plan**: an ordered list of steps, each with a class.

| Class | Meaning | Examples |
| --- | --- | --- |
| safe | Adds something, interrupts nothing | Add party, add user, upload DAR, start the network, take a validator offline |
| disruptive | Interrupts, loses no data | In the shared layout: add, park, or bring back a validator, and change settings. In any layout: stop, unlink |
| destructive | Loses data | Remove unit, remove synchronizer, destroy |

- A UI or CLI action shows its plan and asks before any disruptive or destructive step.
- What a change costs depends on the layout, so the layout classifies it. In the shared layout, every change to the set of nodes restarts the shared hosts, and one plan applies all pending changes with a single restart.
- A hand edit of the spec does nothing by itself, so saving a half-finished file or pulling a branch starts nothing. `apply` reads the file, shows the plan, runs the safe steps, and leaves disruptive and destructive steps waiting until they are approved in the UI or with an explicit CLI flag. In the first release the daemon does not watch the file at all. Later it may show a changed spec as a pending plan, and it still will not act on it.
- A unit that disappears from the spec becomes `orphaned` and keeps running. It is removed only when that step is approved, or it is restored by putting it back in the spec.
- An approval names the step, the unit instance, and the spec revision, and is written to the journal. A new spec revision cancels approvals that have not started.
- The destruction plan lists what is lost, read from the live node where it can be: hosted parties, active contract count, uploaded packages.

A spec revision is the hash of the canonical spec. Each network has one operation queue and one writer, the daemon. The CLI is a client of the daemon and never changes a network itself. A guard file holding the daemon's process id and start time stops a second daemon from taking the same network, and a guard whose process is gone is stale and is replaced.

Three more rules keep the queue from getting stuck or doing harm:

- **Every waiting step has a deadline** and ends as `failed` when it passes.
- **Operations can be cancelled**, and `stop` and `destroy` go ahead of whatever is queued.
- **A destructive step that has started is carried to completion.** Its unit instance is journaled as condemned before the first deletion, and no later spec revision can revive it. Putting the same id back in the spec creates a new instance, and only after the old one is gone.

### 7.5 Operations

An operation is a plan being executed. Each step follows probe, act, probe: it first asks the system whether its effect is already there. Resuming after a crash therefore re-asks the system instead of trusting the journal. The journal is the authority only for what cannot be probed.

| Step | How it is made safe to repeat |
| --- | --- |
| Create containers, networks, volumes | `up` is idempotent for an unchanged render, which is why the render is kept stable. Resources are found by label, never by name: a Compose client killed in the middle of recreating a container can leave it under a temporary name `<id>_<name>`, and the next `up` recognizes and replaces it by its labels `[V]` |
| Get onboarding secret | The secret and the time it was issued are kept in state and reused until the validator is onboarded or the secret is too old. A secret issued just before a crash and never saved is simply never used, and the next attempt gets a new one `[V]`. How long a local SV's secret stays valid is `[M0]` |
| Onboard validator | Probe readiness. The secret stays in the rendered env after success, because changing it would make Compose recreate the container. Resuming an unfinished add continues its plan. It is not a bare `up`. A validator whose host was killed after the SV granted its license resumes with the same secret and ends with one license and one operator party `[V]` |
| Bootstrap synchronizer | Probe every node of the synchronizer, sequencer and mediator, not only the first |
| Link participant, set flag | Probe connected synchronizers and trust certificate flags |
| Allocate party | The API may ignore the hint, so the party id is recorded from the allocation response. The probe looks for the recorded id first, then for a local party with that hint. On a participant linked to several synchronizers it checks the named one |
| Create user, grant right | Probe the user and its rights |
| Upload and vet DAR | Probe package status and vetting state |
| Submit a command | Deterministic command id per step, and the outcome is read from completions starting at an offset recorded before submitting |
| Run script | Cannot be probed. Journaled as started before launch and finished after. Started without finished is `uncertain` |
| Stop, remove, unlink, re-render | Probe container state, resources by label, connected synchronizers, and the applied merged config |
| Restart shared hosts with a new configuration | The configuration that last became ready is kept. If the hosts are not ready by the deadline, it is restored, they are restarted again, and the change is reported as failed |
| Drop a removed validator's databases | Probe whether the databases exist. Done only after the restart without the node has succeeded |

A step that ends `uncertain` is never retried automatically. The user chooses: run again, mark done, or reset the unit. A journal cannot make an arbitrary script exactly-once, so the only automatic rerun is for a script the spec declares idempotent.

### 7.6 Seed semantics

- **Order.** Units and links first. Then parties, then users and rights, then DARs, then scripts. Inside a group, the order written.
- **Parties** are declared with an `alias`. The alias is the name used in the spec, the UI, and script inputs. The party id is resolved per unit instance and stored in state. A party on a validator linked to more than one synchronizer must name its synchronizer. How parties and DARs span several synchronizers is settled when M4 extends the model.
- **Users** name a unit and a list of rights, using the right names in section 4.
- **DARs** name a path and target units. The lock records the checksum and main package id.
- **Scripts** name a DAR, a script, the unit whose Ledger API they run against, a mapping from script party names to aliases, and whether they are idempotent. They run once per network instance. If a unit they touched is removed and re-added, they are marked stale and not rerun on their own. Running them needs `dpm` on the host at the SDK version in the stack manifest. Scripts arrive in M3, and the exact runner flags are checked when that milestone opens.
- **Seed only adds.** Removing an entry deletes nothing on the ledger. The object is shown as not in the spec.
- **Objects created in the UI or CLI** (party, user, right, DAR) are not written into the spec behind the developer's back. They are shown as not in the spec, with one action that adds them. A DAR uploaded through the browser is stored under the state directory by checksum, and that is the path recorded if it is added. Contracts are not captured by the seed. Scripts are the way to recreate them.

### 7.7 What Sandtable guarantees

For every spec revision, the reconciler either reaches a state where observed matches desired, or stops with every unfinished step visible as pending, failed, uncertain, or awaiting approval. It starts no destructive step without a recorded approval for that step and revision, and it finishes every destructive step it has started. After a crash it resumes from the journal and the live system.

It does not guarantee that the spec and the network always match. Operations take time and can fail.

### 7.8 Restarts, adoption, cleanup

- **Restart policy.** Upstream's `always` restarts a manually stopped container when the Docker daemon restarts `[V]`, which would undo a stop and would start a multi-gigabyte network at every login. Docker's documentation says `on-failure` does not restart containers when the daemon restarts, but a reading of the engine's source says it restarts any container whose last exit code was not zero, which a stopped JVM usually has. Units therefore use `restart: "no"`, the only policy with no such doubt, and Sandtable restarts crashed containers itself, a bounded number of times, from its own intent. Upstream services may rely on restarts while starting, so the spike checked. After a stop, every JVM container exits with 143, and Postgres and nginx with 0 `[V]`, which is the case the source reading warns about. Under `restart: "no"`, no container needed a restart in any start of the sv unit or of a validator, except where its memory had been set too low `[V]`. What Docker does with these containers when its daemon restarts is still `[M0]`.
- **After a Docker or machine restart** nothing starts by itself. Units with running intent show as `interrupted`, and Sandtable offers to resume.
- **Daemon start.** The daemon loads state, lists Docker resources by label, and reconciles what it finds with what it recorded. Resources labeled with another network instance are never touched.
- **Adoption.** If the state directory is lost while units run, state can in principle be rebuilt from the labels, the rendered unit directories if they survive, and the nodes themselves. That is not in the first release. Until it exists, the way forward is an approved removal by project name.
- **Unit instances.** Each created unit gets an instance id, used in labels, state, and the journal. Removing and re-adding the same id is a new instance with new keys. Before creating, the driver checks that no resource with that project name exists.
- **Cleanup.** `gc` lists resources labeled with this network's instance id that state no longer needs, such as leftovers of a removed unit. It never offers resources of another instance. Removing them is destructive and goes through a plan. In M1 it only lists.

## 8. Collection contract

Applies to every background reader. Section 14 lists the sources.

### 8.1 Collector states

Each collector is bound to one unit instance and one source, and is always in exactly one state:

`idle`, `connecting`, `catching-up`, `live`, `lagging`, `paused` (unit stopped), `offline`, `unauthorized`, `pruned-gap`, `error`.

It exposes its state, its last offset, the record time it has reached per synchronizer, and its last error. The UI shows this next to any data that depends on it.

### 8.2 Ledger updates

1. Read the ledger end and the latest pruned offsets.
2. Start from the beginning if nothing is pruned. Otherwise start after the pruned offset and report the gap.
3. Read pages of updates forward from the last stored offset. Offsets increase strictly per participant, so storing by unit instance and offset makes duplicates harmless and reconnecting is just reading the next page.
4. Follow new updates by paging, or by the update stream if lower latency is needed. Node's built-in WebSocket client is enough for that `[V]`.
5. Record the record time reached on each synchronizer. A page of transactions carries no checkpoints `[V]`, so the collector asks `/v2/state/ledger-end` with the synchronizer id, which returns the final record time the participant has observed there `[V]`.

The index keeps headers only: offset, update id, kind, synchronizer, record time, command and workflow ids, templates touched, witness parties. Traffic cost is read here too: a participant-wide read on the submitting participant returns it, because the submitting party is within the wildcard `[V]`. Bodies are fetched from the node on demand and kept in a small cache.

Two rules keep this honest:

- **The index is for navigation, the node is for truth.** A party's view of a transaction is fetched from the node with that party's filter, not derived from the index.
- **Active contracts are read on demand** at a stated offset, through the paged endpoint. v1 keeps no live contract set, so there is no snapshot and stream to coordinate.

Participant-wide reading uses a dedicated ledger user with `CanReadAsAnyParty`, created on each validator.

### 8.3 The same transaction on several validators

Offsets are local to a participant. The update id is the same on every participant that sees a transaction, and so is its record time `[V]`. So the update id is the correlation key.

The evidence for a cell comes from the node, not from our index, which may have evicted the entry. Two questions to the validator `[V]`:

- Look the update id up. A participant that saw the transaction returns it. One that did not answers `UPDATE_NOT_FOUND`.
- Convert the transaction's record time on that synchronizer to an offset. A participant that has not reached that time yet answers `RECORD_TIME_NOT_OBSERVED_YET`. An idle participant reached it within a minute in E6. One that has reached it returns the offset of its last update at or before that time.

Converting a time from before the participant joined does not fail: it returns offset 1, contrary to the documentation. So "not linked then" is decided from the record time of the participant's first update on that synchronizer instead.

For a transaction and a validator, the privacy view shows exactly one of:

| Cell | Shown when |
| --- | --- |
| sees | The validator returned the transaction. The cell lists which events and for which hosted parties |
| no events | The validator has observed that record time on that synchronizer and holds no update for it |
| not linked then | The record time is before the validator connected to that synchronizer |
| unknown | Anything else: offline, unauthorized, not caught up, pruned, error. The reason is shown |

"No events" is stated only on positive evidence, and it is worded with care. The Ledger API reports creates, exercises, and archives. A participant whose party is only an informee of a fetch receives part of the transaction, confirms it, and pays for that, yet has no event to return. So the cell says that no ledger events exist for parties hosted there. It does not say that nothing of the transaction reached that validator, and the view explains the difference.

### 8.4 Topology and traffic

- **Topology** is polled per node and per store. Rows are keyed by store, mapping kind, mapping key, and serial. Reading it from each validator as well as from the SV shows propagation.
- **Traffic** is sampled per member per synchronizer on an interval and at operation boundaries. Per transaction: the submitter's `paidTrafficCost`, and each envelope's cost from the SV's sequencer, looked up by the transaction's record time.

### 8.5 Retention

Each index has a cap by count and by bytes. Evicted history is still reachable through the node by offset range, and the index records where its coverage starts. Data from a removed unit instance is kept, labeled as departed, within the same cap.

### 8.6 Required fixture scenarios

Clean run. Reconnect in the middle of a page. Duplicate delivery. Unit stopped. Unauthorized. Pruned offset. A validator that lags. Reassignment events. Topology events in the update stream.

## 9. Architecture

```mermaid
flowchart TB
    subgraph Clients
        UI[Web UI]
        DESK[Desktop shell]
        CLI[CLI]
    end

    subgraph Daemon[Control plane daemon]
        API[Control API]
        OPS[Operation engine]
        REG[Module registry]
        SVC[Shared services]
        COL[Collectors]
    end

    subgraph Disk[Files]
        SPEC[(Spec and lock)]
        STATE[(State and journal)]
    end

    subgraph Modules
        UNITS[Unit kinds]
        LAY[Layouts]
        FEATS[Feature server modules]
    end

    subgraph Core[Core packages]
        RUN[Runtime driver]
        ADPT[Canton and Splice adapters]
    end

    subgraph Net[Docker, shared layout]
        CAN[Canton host: every Canton node]
        SPL[Splice host: every Splice app]
        PG[(Postgres)]
    end

    UI --> API
    DESK --> UI
    CLI --> API
    API --> REG
    API --> OPS
    REG --> FEATS
    FEATS --> SVC
    SVC --> ADPT
    SVC --> COL
    COL --> ADPT
    OPS --> UNITS
    OPS --> LAY
    OPS --> SPEC
    OPS --> STATE
    UNITS --> ADPT
    LAY --> RUN
    RUN --> Net
    ADPT --> Net
```

### Layers

- **Model** (`packages/model`): schemas, the domain model, and every interface named below. The only package everything depends on. Named "model" so it is not confused with Daml contracts.
- **Unit kinds** (`units/<kind>`): what a node needs and the steps that make it join or leave. No knowledge of containers.
- **Layouts** (`layouts/<name>`): turn what the units need into Compose projects, and say what a given change costs in that layout.
- **Runtime driver** (`packages/runtime`): runs Compose for one project at a time. Lifecycle, config resolution, logs, container stats, pre-flight, discovery by label.
- **Adapters** (`packages/canton-client`): the only code that speaks upstream wire formats. Returns domain model types. Every call takes an explicit actor.
- **Services** (`packages/services`): the operation engine, and the application services that features share: network, identity, ledger, packages, collectors. Features receive them through a context and never import each other.
- **Store** (`packages/store`): the state file, the journal, and the in-memory indexes.
- **Daemon** (`apps/daemon`): HTTP server and module registry. It wires the packages together and holds no logic of its own.
- **Web UI** (`apps/web`): a shell that mounts feature panels. Talks only to the control API.
- **Desktop** (`apps/desktop`): Electron shell.
- **Testkit** (`packages/testkit`): a fixture daemon, a fake Compose driver, fake adapters, and the fixture recorder.

### Interfaces

Drafted in `packages/model`, to be reviewed and frozen at the end of M0. The code is the reference. In short:

- **`UnitKind`** (`units.ts`), one per node kind in `units/<kind>`. `contribute` is pure and returns a `Contribution`: Canton and Splice configuration blocks, databases, ports, environment variables, extra configuration, and memory and connection estimates for pre-flight. `steps(action, unit)` returns the steps for `join`, `leave`, or `seed` in two phases, `prepare` and `settle`. `probe` reports an `Observation`. Port bindings use the endpoint names in `ENDPOINT_NAMES`. A unit kind never names a container.
- **`Layout`** (`units.ts`), one per layout in `layouts/<name>`. `render` is pure and turns the included units into Compose projects, generated files, and a configuration hash. `classify` compares two renderings and says which hosts restart, for how long, and the step class. `hostsOf` names where a unit kind runs. `apply` returns the steps that bring the hosts to a rendered configuration, and a rollback is the same steps with the last configuration that became ready. `release` deletes a removed unit's data. A change runs every unit's `prepare` steps, then `apply` once, then every unit's `settle` steps.
- **`StepDef` and `StepContext`** (`units.ts`). A step has a class, a title, what it interrupts and loses, a deadline, `probe`, and `act`. The context carries the spec, a working copy of state, the rendered layout, the runtime driver, node access, the journal, and an abort signal.
- **`RuntimeDriver`** (`runtime.ts`), implemented by `packages/runtime`: pre-flight, the merged config, up, stop, down, snapshot, stats, exec, logs, and image digests, one Compose project at a time.
- **`NodeAccess`** (`nodes.ts`), implemented by `packages/canton-client`: `ledger(unit, actor)`, `validatorApp(unit)`, `svApp()`, and `scan()`. Every failure is a `NodeError` with a reason.
- **`ServerModule`** (`modules.ts`) and **`WebModule<Screen>`** (`web.ts`), one pair per feature. A server module has routes made with `handler`, collectors, and CLI commands. It receives `NetworkService`, `NodeAccess`, `CollectorService`, and `EventPublisher` through its context. A web module has a nav item and a lazily loaded screen, and its screen receives `WebContext`.

The unit rules of section 6.3 and the linking rule of section 6.4 are checked on the merged config that Compose resolves, which needs the Docker client but no running daemon.

## 10. Model

`packages/model` holds the schemas, the domain model, and the interfaces. It was drafted at the end of M0 from what the spike proved. It is reviewed at M0's exit, and after that it changes only through reviewed changes of its own. Each surface freezes when the milestone that needs it starts. Its README maps each file to what it holds and to who implements it.

### 10.1 Spec

`spec.ts`. The spec M1 and M2 accept:

```json
{
  "apiVersion": "sandtable/v1",
  "name": "demo",
  "stack": "splice-0.10.3",
  "runtime": { "layout": "shared", "portBase": 20000 },
  "units": [
    { "id": "global", "kind": "sv" },
    { "id": "bank-a", "kind": "validator" },
    { "id": "bank-b", "kind": "validator", "connects": ["global"] }
  ],
  "seed": {
    "parties": [
      { "alias": "alice", "on": "bank-a" },
      { "alias": "bob", "on": "bank-b" }
    ],
    "users": [
      { "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }] }
    ],
    "dars": [
      { "path": "./.daml/dist/app-1.0.0.dar", "on": ["bank-a", "bank-b"] }
    ]
  }
}
```

`runtime` and `seed` may be left out. `connects` defaults to the sv unit.

Rules the schema enforces: names and ids are lowercase letters, digits, and hyphens, and start with a letter. A network name is at most 16 characters and a unit id at most 20, because together they become container names that must fit in a 63-character host name. Exactly one `sv` unit. `connects` targets are the sv unit. A validator id is not one of the names upstream gives its own nodes, and gives a valid party hint that no other validator shares. The port base is a multiple of 100, at least 10000, and every block stays below the ephemeral range. Aliases are unique, and the first declaration wins. A user is not one Sandtable creates for itself, and its party rights name aliases hosted on its own validator. Every problem is reported at once, with its path.

Run intent is not in the spec. Parking is a run intent in state, set with a `set-intent` change.

Extended later, each through a reviewed change: synchronizer units, `{ "id": "private-1", "kind": "synchronizer" }`, and parties that name a synchronizer (M4). Seed scripts (M3):

```json
{ "id": "init", "dar": "./.daml/dist/app-scripts-1.0.0.dar", "name": "Setup:init", "on": "bank-a", "parties": { "alice": "alice", "bob": "bob" }, "idempotent": false }
```

And `"layout": "isolated"`. Until then, a spec that uses them is rejected.

A JSON Schema for editors is emitted to `packages/model/schema/sandtable-spec-v1.json`. A test fails when it is out of date.

#### From milestone A (v6): the network spec and app specs

Phase A6 replaces `sandtable/v1` with two documents. Nothing of Sandtable is published, so there is no conversion layer: a v1 spec is refused with a message that says how to write it as v2, and the presets, fixtures, and qualification specs are rewritten.

The **network spec**, `sandtable.json`, names the synchronizer, lists the apps, and declares the nodes that belong to no app, such as a wallet validator for an app's users:

```json
{
  "apiVersion": "sandtable/v2",
  "name": "tokens",
  "stack": "splice-0.10.3",
  "runtime": { "layout": "shared", "portBase": 20000 },
  "synchronizer": { "id": "global" },
  "apps": [
    { "path": "../registry/sandtable.app.json" },
    { "url": "https://example.com/dex/sandtable.app.json", "sha256": "<sha256>" }
  ],
  "validators": [{ "id": "wallet" }],
  "seed": {
    "parties": [
      { "alias": "alice", "on": "wallet" },
      { "alias": "bob", "on": "wallet" }
    ],
    "users": [{ "id": "alice", "on": "wallet", "rights": [{ "actAs": "alice" }], "primaryParty": "alice" }],
    "dars": [{ "path": "../registry/dist/registry-1.0.0.dar", "on": ["wallet"] }]
  }
}
```

An **app spec**, `sandtable.app.json`, kept wherever the app is, declares the validators that run the app, and what it seeds on them:

```json
{
  "apiVersion": "sandtable-app/v1",
  "app": "registry",
  "title": "Token registry",
  "synchronizer": "global",
  "validators": [{ "id": "registry" }],
  "seed": {
    "parties": [{ "alias": "registry-admin", "on": "registry" }],
    "users": [
      { "id": "registry-admin", "on": "registry", "rights": [{ "actAs": "registry-admin" }], "primaryParty": "registry-admin" }
    ],
    "dars": [{ "path": "./dist/registry-1.0.0.dar", "on": ["registry"] }]
  }
}
```

Rules, all checked before anything runs, every problem reported at once with its file and path:

- **One synchronizer.** The network spec declares the one SV as `synchronizer`. Every app spec names it in `synchronizer`, or the network does not start, and the error names the app. More synchronizers arrive in M4.
- **An app is the validators that run it.** An app spec seeds parties, users, and DARs only on its own validators. A validator belongs to at most one app. The people who use an app are not part of it: their validators and parties are declared in the network spec, or in another app.
- **Unique names.** App ids, validator ids, party aliases, and user ids are unique across the network spec and every app spec. A clash is an error that names both files. This replaces v1's "the first declaration wins" for aliases.
- **Files.** Paths in an app spec are relative to that file. An app spec named by URL carries a sha256, and so does every DAR named by URL, as in v5. A DAR named by more than one file is uploaded once per validator.
- The v1 rules on names, lengths, upstream's node names, users, and the port base stay.

The daemon merges the files into one **resolved spec**: the v1 units and seed, plus each app's id, title, source, and the validators, parties, users, and DARs it declared. Unit kinds and layouts see units and seed only, never apps. The spec revision covers every file, so a change to an app spec is a change of the network, planned and approved like any other. The daemon watches every local file the network spec names. A change made from the UI or the CLI is written to the file that declares what it changes, when that file is local: a validator added to an app goes into the app's spec, and anything else into the network spec. An app spec named by URL is never written.

JSON Schemas for both are emitted to `packages/model/schema/`.

#### From milestone W: workflow specs

Approved by the maintainer on 2026-12-03, as W1's model change (`packages/model/src/workflow.ts`). W1 builds on it. A workflow spec is its own file, listed in the app spec it belongs to:

```json
{ "workflows": [{ "path": "./workflows/dvp.json" }] }
```

A path is relative to the app spec. An app spec named by URL names its workflow specs by URL, each with its sha256, as it does its DARs. The resolved network lists every app's workflow specs by path from `sandtable.json`.

The file, `sandtable-workflow/v1`, as an agent writes it (two of its seven steps):

```json
{
  "apiVersion": "sandtable-workflow/v1",
  "id": "dvp",
  "title": "Delivery versus payment",
  "summary": "The venue settles a trade against two registries: the buyer's USD for the seller's bond, both or neither.",
  "roles": [
    { "id": "buyer", "title": "Buyer" },
    { "id": "seller", "title": "Seller" },
    { "id": "venue", "title": "Venue", "party": "dex-operator" },
    { "id": "cash-registry", "title": "Cash registry" },
    { "id": "bond-registry", "title": "Bond registry" }
  ],
  "runs": { "keys": [{ "interface": "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation", "field": "allocation.settlement.settlementRef.id" }] },
  "steps": [
    {
      "id": "buyer-locks",
      "title": "Buyer locks USD",
      "summary": "The buyer allocates USD to the payment leg, and the cash registry locks the holdings.",
      "actor": "buyer",
      "exercise": {
        "interface": "#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory",
        "choice": "AllocationFactory_Allocate"
      },
      "disclosed": [{ "contract": "AllocationFactory", "from": "cash-registry" }],
      "visibleTo": ["buyer", "venue", "cash-registry"],
      "next": ["settle", "usd-released"]
    },
    {
      "id": "usd-released",
      "title": "USD released",
      "summary": "The buyer withdrew the USD, or all three cancelled the allocation.",
      "outcome": "other",
      "reachedBy": [{ "actor": "buyer", "exercise": { "interface": "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation", "choice": "Allocation_Withdraw" } }]
    }
  ]
}
```

- **Roles** are listed in the order they take their colors. A role names no party: each run binds it to the party that acted (decision 42). `party` pins a role to an alias the network seeds.
- **A step** is one transaction (decision 38). It names its `actor`, one `create` (a template) or `exercise` (a choice on a template or through an interface), the roles expected to see it in `visibleTo`, and the steps that can come `next`. It may list what it takes in `disclosed`, with the app whose API serves each, and `inside`, the legs of its transaction, each with its own action, `visibleTo`, and `disclosed`.
- **An outcome** is a step with `outcome`: `success` when the run did what the workflow is for, `other` when it ended another way. It has no action of its own. A step leads to it through `next`, and `reachedBy` says which transactions or which deadline reach it.
- **Run keys** name a field whose value every transaction of one run shares, read from a template's arguments or an interface's view. Runs are grouped by workflow id first, then by these keys, then by lineage (decision 41).
- **Names in full.** A template or interface is `#<package-name>:<Module>:<Entity>`, which stays the same across a package's versions. Ids are lowercase with hyphens, at most 40 characters. Titles are at most 24 characters for steps and roles, and summaries at most 280, so they fit on the board. The file holds no layout (decision 40).

Rules, checked before the file is used, every problem at once with its file and path: roles, steps, and legs are declared before they are named, and step and leg ids are used once; a step has an actor, one action, `visibleTo`, and `next`, and an outcome has none of them; an exercise names a template or an interface, not both; the flow has a first step, reaches every step from it, and every step can still reach an outcome, so a loop needs a way out. Across files: one id per workflow in an app, `disclosed` names apps of the network, and a pinned `party` is an alias the network seeds. The names of templates, interfaces, and choices are checked against the DARs by the Workflows feature (W1), which reads them. A JSON Schema is emitted to `packages/model/schema/sandtable-workflow-v1.json`.

##### For W2: step conditions

Approved by the maintainer on 2026-12-03, as a model change of its own. W2 builds on it. A step's action alone does not always say which step a transaction is. In the token example's registry, a transfer and a burn both start with `TransferFactory_Transfer` and differ only in the receiver, and accepting, rejecting, and withdrawing are the same three choices in the transfer, the mint, and the burn. Lineage places every step after the first: an accept consumes the instruction the first step created. The first step needs something more, so a step or a leg may list conditions in `where`, all of which a transaction must meet:

```json
{
  "id": "request",
  "title": "Holder asks to burn",
  "actor": "holder",
  "exercise": {
    "interface": "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory",
    "choice": "TransferFactory_Transfer"
  },
  "where": [{ "field": "transfer.receiver.id", "equals": "cip-112/burn" }]
}
```

- `field` is a path through records, as a run key's is.
- `in` says where it is read: `argument`, the choice's argument, which an exercise reads by default, or `contract`, the contract the choice is exercised on, or the one a create creates, which a create reads by default.
- `equals` gives one value, or `oneOf` several, as the JSON Ledger API writes them: Text, Party, Int64, and Numeric as strings, Bool as a boolean, and an Optional's None as null.

Rules: a condition has one of `equals` and `oneOf`; a create has no argument to read; an outcome has no conditions. Whether a field exists in the choice's argument or the contract, with a type its value can have, is to be checked against the DARs by the Workflows feature, as names are; W2 reads conditions when it matches, and does not check field paths yet.

### 10.2 Lock

`lock.ts`.

```json
{
  "lockVersion": 1,
  "sandtable": "0.1.0",
  "stack": { "id": "splice-0.10.3", "manifest": "<sha256>" },
  "images": { "<image>": "sha256:..." },
  "portBlocks": { "global": 0, "bank-a": 1, "bank-b": 2 },
  "dars": { "./.daml/dist/app-1.0.0.dar": { "sha256": "...", "mainPackageId": "..." } }
}
```

A unit's ports start at `portBase + 100 * block`.

From milestone A (v6), the lock also records each app spec's source and sha256, so a network opened from the same files on another machine gets the same apps.

### 10.3 State

`state.ts`. Per network: instance id, creation time, the applied spec revision, units, departed units, and the configuration that last became ready (its hash and units), which is what a failed change rolls back to. Per unit: instance id, kind, run intent, port block, onboarding secret, identity (participant id and operator party), alias to party id, seed status and fingerprint per entry, and whether it is condemned. A departed unit keeps its participant id, because its license and party hostings stay on the synchronizer. The journal is a list of entries, one per event: operation started, approved, step started, finished, or failed, unit condemned, rolled back, and operation finished. Operations are reconstructed from it.

### 10.4 Stack manifest

`stack.ts`.

```json
{
  "id": "splice-0.10.3",
  "splice": "0.10.3",
  "canton": "3.7.4",
  "damlSdk": "3.7.3",
  "minCompose": "2.26.0",
  "upstream": { "repository": "canton-network/splice", "tag": "0.10.3", "path": "cluster/compose" },
  "upstreamFiles": {
    "localnet/compose.yaml": { "sha256": "..." },
    "validator/start.sh": { "sha256": "...", "executable": true }
  }
}
```

The first manifest, `stacks/splice-0.10.3.json`, exists with 72 files pinned: upstream LocalNet, and the validator and SV bundles. `upstreamFiles` lists every upstream file a unit kind reads or imitates, including `start.sh`, because our renderer reproduces what that script exports. `minCompose` is upstream's stated minimum `[V]`. `!override` is reported to need Compose 2.24.4, which is below that, and was confirmed here only on 5.3.1. Qualification results live in a separate file per stack (section 16), also defined in `stack.ts`. The manifest also pins the Admin API protos: `protos` names the image and folder they ship in (`canton`, `/app/protobuf`, spike F19) and the sha256 of each of the 152 files. The daemon copies them out of the local image into `.sandtable/cache/protos/<stack>/` on first use, through a stopped temporary container, and checks every file. The OpenAPI bundle is not pinned yet.

### 10.5 Domain model

Our own stable types, independent of upstream wire formats. For M1 and M2: `network.ts` (hosts, units, links, departed units, endpoints, memory, log lines), `plan.ts` (plans, steps, approvals, network changes), `ledger.ts` (parties, users, rights, packages, vetting, update headers, updates, events, active contracts, collector status, visibility cells, commands), and `nodes.ts` (`Actor`, the node APIs, `NodeError`). Topology transactions, reassignments, and traffic samples and balances arrive with M3, M4, and M5.

### 10.6 Control API

`api.ts` and `modules.ts`. Plain JSON over HTTP. Live updates over Server-Sent Events, read with streaming `fetch` so the session token travels in a header. Each feature owns its routes under `/api/<feature>`. The core owns `/api/network` (observed status and changes), `/api/env`, `/api/plans` (plans from a spec, approval, cancel), `/api/units/:id/logs`, and the event stream at `/api/events`. Errors are `{ "error": { "code", "message", "details" } }`. The session token travels as `Authorization: Bearer <token>`. One `route` declaration serves the typed web client, the server `handler`, and the CLI. Types are shared by the daemon, the UI, and the CLI. A feature describes its CLI commands in `shared/`, and the CLI builds its command table from those descriptions. Every route a feature adds is reachable from the command line without the CLI knowing the feature.

## 11. Dependencies and toolchain

### Policy

1. Prefer the platform: Node built-ins and browser APIs.
2. A dependency is allowed only if it has been widely adopted for years, is actively maintained, and replacing it in-house would be a real project. Official upstream libraries count.
3. Anything small or recent is written in-house as a module behind an interface.
4. Adding a dependency needs its own change with a justification. CI fails if any `package.json` lists a package that is not in `dependency-allowlist.json`.

### Allowlist

| Dependency | Used for |
| --- | --- |
| TypeScript, pinned to the 6.0 line | Language. Needs 5.8 or newer for the check that keeps code runnable by Node directly. 7.0 is the native rewrite, released in July 2026, and can wait |
| React, React DOM | UI |
| Vite, `@vitejs/plugin-react` | UI build and dev server |
| `@grpc/grpc-js`, `@grpc/proto-loader` | Canton Admin API. Official, pure JavaScript, loads `.proto` files at run time |
| zod | Spec and API boundary validation, emits JSON Schema. Replaceable by hand-written validators if wanted |
| Electron | macOS desktop shell |
| ESLint, Prettier | Lint and format |
| Playwright | UI end-to-end tests |
| Type packages for Node, React, React DOM | Types only |

### Built in-house or built in

| Need | Approach |
| --- | --- |
| Running TypeScript | Node 22.18 and newer run `.ts` files directly. Daemon, CLI, tools, and tests need no build step. Code is limited to syntax Node can strip `[V]` |
| The npm package | A release artifact built from the sources, because Node does not strip types under `node_modules` `[V]`: Node 22.18 refuses a `.ts` module there with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, checked on 2026-12-01. `tools/package` (`npm run package`) compiles every runtime module to `.js` at its own path with Node's own type stripper, rewrites `.ts` and `@sandtable/*` imports to relative `.js` ones (TypeScript's parser finds them), adds the web UI built by Vite, stacks, presets, the template, and the hello example, and packs it with `npm pack`. Its dependencies are only the runtime packages the compiled code imports. Code finds Sandtable's own files through `packages/install`, which works in both trees. The repository itself still has no build step |
| Unit tests | `node:test` `[V]` |
| Monorepo | npm workspaces, packages exporting their `.ts` sources `[V]` |
| HTTP server and routing | `node:http` with a small router |
| Live updates to the UI | Server-Sent Events, read with streaming `fetch` |
| Streams from nodes | Paged HTTP first. Node's built-in WebSocket if a push stream is needed `[V]` |
| Compose overlay | A small YAML writer. We only write YAML, never parse it |
| Reading merged Compose config | `docker compose config --format json` |
| State | JSON file and JSON-lines journal. `node:sqlite` if ever needed |
| Typed API client, UI data cache, UI router | Small modules |
| UI components, canvas, charts | `packages/ui` on native elements, CSS modules, and SVG |
| Splice and Ledger HTTP clients | Hand-written narrow types, checked by fixtures and qualification |
| JWT minting, CLI parsing | `node:crypto`, `node:util` |
| Containers | Shell out to `docker compose` |

## 12. Security

This is a local development tool that runs networks with public demo credentials. The goal is that it cannot be driven from outside the developer's own session.

- **Daemon.** Binds to 127.0.0.1. Every request, including event streams, carries a per-session token in a header. The token reaches the UI in the URL fragment the daemon prints or opens at start, and is never sent in a query string. The wallet's event stream is the one exception, for a token of its own (decision 27). The daemon checks the `Host` header, which blocks DNS rebinding, and the `Origin` header. No cross-origin access. The UI is served from the same origin.
- **Agents.** A coding agent reaches Sandtable through the MCP server in `apps/mcp`, with its own token, never the session token. The agents feature issues tokens with read or operate access, keeps only their sha256 in the network's state folder, and lets the daemon know them through a module's `Credentials`. Every route says who may call it (model `ROUTE_ACCESS`): read routes for any agent, change routes for operate agents, and session routes, such as managing agents, for the person only. The daemon logs every change an agent makes. Removing `features/agents` removes agent access. Tokens keep a well-behaved agent to what the person allowed; any program running as the person can read Sandtable's files, so they are no boundary against it.
- **Node endpoints.** All published on 127.0.0.1, never on all interfaces. In the default layout every Ledger API request needs a token `[V]`. The signing secret is upstream's public one, so this separates users from each other and does not keep anyone out. The Admin API of every node has no auth, and the UI says so. In the isolated layout, upstream's bundle also lets requests with no token through, and publishing its JSON Ledger API directly bypasses the origin and host checks upstream's nginx applies `[V]`.
- **No real assets.** Database passwords and token secrets are upstream's published defaults. The UI and docs say never to point this at real value.
- **A spec is code.** It names DARs to upload and scripts to run on the host, and from milestone A the app specs it composes name more. Every `apply` lists the DARs and scripts that are new since the last applied revision, with the file that names each, before running anything. Files named by URL carry a sha256 and are checked.
- **Secrets on disk.** Onboarding secrets live in `unit.env` with owner-only permissions, inside a directory that is git-ignored.
- **Desktop.** Context isolation on, no Node in the renderer, daemon in a utility process.
- **Apps run outside Sandtable.** From milestone A (v6), Sandtable serves no app's UI and runs no app's code. A person's app reaches its validators with tokens from the connection contract, as any client of a local network does. v5's app gateway, examples, and review step are removed.

## 13. Repository layout

```
apps/
  daemon/            HTTP server, module registry
  web/               UI shell that mounts feature panels
  desktop/           Electron shell
  cli/               thin client over the control API
packages/
  model/             schemas, domain model, interfaces
  install/           where Sandtable's own files are, in a checkout or the npm package
  runtime/           Compose driver, pre-flight, discovery
  canton-client/     transports and adapters for Ledger API, Admin API, Splice APIs
  services/          operation engine and shared application services
  store/             state file, journal, in-memory indexes
  ui/                in-house components, canvas, charts
  testkit/           fixture daemon, fake driver, fake adapters, fixture recorder
units/
  sv/
  validator/
  synchronizer/
layouts/
  shared/            every node in two shared processes. The default
  isolated/          one Compose project per unit. Later
features/
  network/           each feature: shared/, server/, web/
  deploy/
  ledger/
  topology/
  permissions/
  synchronizers/
  traffic/
stacks/              one manifest and one qualification record per supported stack
presets/             ready-made specs
fixtures/            recorded API responses per stack
e2e/                 qualification suites and the spike's experiment scripts
tools/
  stack-bump/        upgrade automation
  checks/            dependency allowlist and import boundary checks
  package/           builds the npm package into release/, which git ignores
docs/
AGENTS.md
```

The npm package is this tree's runtime part compiled to JavaScript at the same paths: `apps/cli`, `apps/daemon`, `apps/mcp`, `packages/*/src`, `units/`, `layouts/`, each feature's `server/` and `shared/`, the built `apps/web/dist`, `stacks/`, `presets/`, `examples/template`, and `examples/hello`. From milestone A (v6), `samples/` replaces `examples/`, and `features/apps` is removed: `samples/hello` holds the hello network as a network spec and one app spec, for the docs and the qualification suites. No tests, testkit, fixtures, docs, or tools. Because the layout is the same, features are discovered by folder in both.

A feature has three entry points. `shared/` holds route types and has no Node or browser imports. `server/` exports a `ServerModule` and is the only part the daemon loads. `web/` exports a `WebModule` and is the only part the web app loads. A check fails the build if `web/` imports `server/` or the reverse.

## 14. Feature to data source map

| Feature | Source | Status |
| --- | --- | --- |
| Unit health | Docker state and exit reason. Participant `/readyz` and `/livez`. `/api/validator/readyz`, `/api/scan/readyz`, `/api/sv/readyz` | `[V]` |
| Onboarding secret | `POST /api/sv/v0/devnet/onboard/validator/prepare` on the SV app | `[V]` |
| Synchronizer links | `/v2/state/connected-synchronizers`, `SynchronizerConnectivityService` | `[V]` |
| Topology transactions and mappings | `TopologyManagerReadService` per store. From M3 | `[V]` |
| Vetting matrix | `/v2/package-vetting/list`, topology vetted packages | `[V]` |
| DAR upload and vetting | `/v2/dars` with vetting parameters, `/v2/package-vetting/update` | `[V]` |
| Parties | `/v2/parties` | `[V]` |
| Users and rights | `/v2/users`, `/v2/users/{id}/rights` | `[V]` |
| Tokens | HS256 with the unit's audience, minted locally | `[V]` |
| Update list | `/v2/updates/get-updates-page`. Each item wraps one update: `{ update: { Transaction: { value } } }` | `[V]` |
| View for one party | Update lookup with that party's filter, ledger-effects shape | `[V]` |
| View for a whole validator | Wildcard filter as a user with `CanReadAsAnyParty`, created by Sandtable on each participant | `[V]` |
| Transaction tree | `/v2/updates/update-by-id` or by offset | `[V]` |
| Active contracts | `/v2/state/active-contracts-page` | `[V]` |
| Privacy view | Update lookup by id, `/v2/state/convert-record-time-to-offset`, and `/v2/state/ledger-end` on every validator, section 8.3 | `[V]` |
| Command submission | `/v2/commands/submit-and-wait-for-transaction`, `/v2/commands/command-completions` | `[V]` |
| Reassignment | `/v2/commands/submit-and-wait-for-reassignment` | `[V]` |
| Cost estimate before submitting | `/v2/interactive-submission/prepare` | `[V]` |
| Cost paid per transaction | `paidTrafficCost` on the submitter's completion, and on its transaction when read with the submitting party's filter | `[V]` |
| Traffic totals per member | Scan traffic-status. Participant `TrafficControlService` | `[V]` |
| Traffic per envelope | The SV's sequencer, `SequencerTrafficInspectionService.GetTrafficSummaries`, by the transaction's record time | `[V]` |
| Traffic parameters | Scan `GET /v1/dso`: `amulet_rules`, `decentralizedSynchronizer.fees`, and the mining round's prices | `[V]` |
| MainNet traffic parameters | A MainNet Scan's `GET /v1/dso`, read by a maintainer command, or entered by hand with its source | `[M0]` |
| Hosting a party | `TopologyManagerWriteService.Authorize` on the owner and on each host | `[V]` |
| Decentralized namespaces | `VaultService.GenerateSigningKey`, `Authorize`, `ListDecentralizedNamespaceDefinition` | `[V]` |
| External parties | Ledger API `GenerateExternalPartyTopology`, `AllocateExternalParty`, and interactive submission | `[V]` |
| Workflow steps (W) | The index's update headers: workflow id and templates touched, and from W2 the interface of each exercised event (`interfaceId`). The update from the node decides a match | `[V]` |
| Workflow runs (W) | The transaction's `workflowId`. A field of a contract's arguments, or of its interface view read through an `InterfaceFilter` with `include_interface_view` | `[V]` |

## 15. Reproducibility

**The claim.** The same spec and lock give a network with the same topology, the same configuration, the same upstream artifacts, the same ports, and the same seed inputs, on any machine that meets the requirements.

**What is pinned.** The stack manifest by checksum, and through it every upstream file. Images by digest. Port blocks. DARs by checksum. Sandtable version. Versions of Docker, Compose, and dpm are recorded but not enforced.

**What differs every time.** Keys, so party ids, participant ids, synchronizer ids, and contract ids. Record times and round numbers. Coin balances. The outcome of scripts that are not deterministic.

**Modes.** `apply` in development updates the lock when an input changes and says what changed. `apply --frozen` fails on any mismatch, including a DAR whose bytes differ from the lock.

**For applications.** Because ids differ, `sandtable env` exports the resolved party ids, endpoints, and tokens after every apply.

## 16. Stack qualification and upgrades

### Qualification

A stack is not supported as a whole. It is qualified per capability by a suite that runs against a real network. Results are stored in `stacks/<id>.qualification.json` with the date and tool versions. The UI and CLI disable or label any capability that is not qualified on the active stack.

| Capability | The suite proves |
| --- | --- |
| lifecycle | `minimal` comes up. Validators are added in one plan with one restart. One is parked and brought back, one is removed and re-added under the same id. An invalid node is rolled back |
| recovery | The daemon is killed during a change, a shared host is killed, Docker is restarted. The network converges with no duplicates. From M2 it also kills the daemon during seeding |
| ledger | Parties, a DAR, a two-party workflow. Each party's and validator's view is as expected. The same transaction is matched across validators |
| permissions | Submitting without act-as is refused. Reading without read-as is refused. Granting and revoking change the outcome |
| privacy | With a two-party workflow between two validators, an uninvolved third participant shows "no events", and "unknown" while it is stopped. A case with a fetch-only informee is included |
| multiSync | A second synchronizer is added, two validators link to it, a contract is created there and reassigned |
| hosting | A party hosted on three validators with Submission, Confirmation, and Observation: each host receives the views, and only the Submission host submits. A threshold change. A party in a namespace of three owners, created with threshold 1 and raised to 2, confirms with two of three hosts |
| traffic | For the token example's transactions, the formula reproduces the cost of every envelope the SV's sequencer reports, and the envelopes add up to `paidTrafficCost`. Member totals move by at least the paid cost. A top-up happens when configured |
| externalParties | An external party hosted on two validators with threshold 2 submits through prepare and execute, signed by Sandtable's wallet |

Checking that responses have the right shape remains the cheapest layer, run on every change against fixtures. It shows shape compatibility, not correct behavior.

### Staying current

- **Tracking.** A scheduled job reads the Splice releases page and the docs version dashboard. On a new version it runs `stack-bump`.
- **stack-bump.** Creates a manifest, then diffs every file in `upstreamFiles` and the OpenAPI entries for the endpoints we call against the previous stack, prints what changed, and runs the qualification suites.
- **Why upgrades stay cheap.** Units run upstream files unmodified. Our coupling is the overlay (service names, ports, a few variable names), the env we render in place of `start.sh`, and the adapters. The diff covers the first two and qualification covers the third.
- **Support window.** One stack, the DevNet one, until M6. After that, the stacks MainNet, TestNet, and DevNet run. Qualification needs a real network, so it runs on the maintainer's machine or a self-hosted runner, one stack at a time.

## 17. Traffic methodology

A local network runs the same sequencer code as MainNet, so the cost of a local transaction is exact for that network. What differs on MainNet is the parameters and the number of SVs. Sandtable shows four things, always apart.

**Exact, on this network.** Facts from the nodes.

- Per transaction: each envelope's cost from the SV's sequencer, and their sum, which equals `paidTrafficCost`. Each envelope's size is recovered from its cost, its recipients, and the factor, and the formula must give the cost back exactly.
- Per member: balances over time from `TrafficControlService`, the change across a window, and the part not attributed to observed submissions: ACS commitments, topology transactions, and automation such as reward collection and top-ups.

**Projected to MainNet.** The same transaction, recomputed.

- Recipients: the mediator group counted as MainNet's mediators, and for a view the DSO party sees, MainNet's SV participants.
- Size: each recipient participant adds an encrypted key to a view's envelope. The bytes per recipient are measured locally by hosting a party on one, two, and three validators (milestone B).
- Parameters: from the dated snapshot of MainNet's below.
- Compared with MainNet where possible: Scan `/v0/events` publishes per-envelope traffic summaries of real transactions where SVs record them, so the projection of a workflow that runs on both, such as a token standard transfer, is compared with MainNet's own numbers `[M0]`.

**Priced.** Bytes in USD and coin: the free allowance and its refill, extra traffic at the round's traffic price or `extraTrafficPrice`, top-ups in steps of the minimum top-up, and the coin price.

- For a workload: a mix of transactions per day, a timing profile from evenly spread to fully bursty, which validator submits, measured background traffic, and a retry rate.
- Outputs: bytes per day by category, how much the free allowance covers, purchased traffic, top-ups, and cost per month in USD and coin. Each is a range between the evenly spread and bursty profiles, printed with the assumptions that produced it.

**Estimated.** Once milestone X brings interactive submission, the prepare-time estimate is shown next to the exact cost, and its error is kept per template and choice. It is never presented as a bound on anything larger than one transaction.

**Keeping it current.**

- The stack manifest records the formula's source: the Canton tag, and the files and lines it comes from. A stack whose formula changed is a reviewed change to the copy and to the manifest.
- The traffic qualification suite fails when the copy no longer reproduces every envelope's cost, so a stack cannot be qualified for traffic until the copy follows.
- MainNet's parameters live in `stacks/networks/mainnet.json`, with the date they were read and the Scan they came from. A maintainer command reads them again and writes the file for review. The UI shows that date, and warns when it is older than 30 days.
- A maintainer page lists what to re-check on a stack upgrade: the upstream files, the parameters, and the suite.

**Documentation.** A user page says what is charged and who pays, gives the formula with a worked example from a real local transaction, separates exact, projected, and priced, and states each difference from MainNet with its size.

**Known gaps.** MainNet's protocol version, `base_event_cost`, and `free_confirmation_responses` are not published, so projections assume those of Splice's SV app and say so. A projection is for one transaction shape on the snapshot's parameters, not a bound.

## 18. Milestones

### M0. Spike and model

Serial, one agent, with the maintainer reviewing. Experiment scripts are in `e2e/spike/`, and findings in `docs/spike-findings.md` with commands, observations, and numbers.

Done:

| # | Experiment | Result |
| --- | --- | --- |
| E1 | SV alone, one process per component | Passed. It founds its network and issues onboarding secrets |
| E2 | Validators isolated and linked | Passed with one real validator, including an SV restart, and for naming with three skeleton validators and a negative control. Two real validators at once not run |
| E10 | Budgets | Measured for both layouts. Section 3 |
| E11 | Validators in shared processes | Passed. An SV and ten real validators in 6.9 GB |
| E12 | Every validator generated | Passed. Both upstream validator roles off, container names overridden, an SV and three validators from one description in two phases. Running it again took 9 seconds and changed nothing |
| E4 | Interrupted and failed changes | Passed. Seven crashes while adding a validator: the driver stopped after a secret was issued, between two databases, and with Compose killed mid-restart, and the Splice or Canton host killed before and after the license was granted. Every resume converged with no duplicate party, license, or database. A validator that cannot start took the Splice host down and the last configuration that became ready was restored. Seeding is not implemented yet, so its interruption moves to M2 |
| E5 | Remove and re-add | Passed. Removal is refused until approved, drops the databases, and leaves the license on the SV. The same id comes back with a new identity |
| E13, parking | Park and bring back | Passed. A parked validator keeps its data and returns with the same identity |
| E14 | Postgres connections | Passed. The indexer setting for Canton 3.7.4 is `parameters.ledger-api-server.indexer.ingestion-parallelism`, read from the jar. With smaller pools, ten validators use 526 connections instead of 762, and the network 6.3 GB |
| E6 | Read paths | Passed. The update id is the same on every participant that sees a transaction. Uninvolved participants answer `UPDATE_NOT_FOUND`, and record-time conversion tells whether they have reached that time. Vetting for every participant is readable from any one. Admin API protos ship in the `canton` image |

Remaining before the model freezes, all in the shared layout:

| # | Experiment | Passes when |
| --- | --- | --- |
| E3 | Restarts | Partly done by accident (F20): after a Docker Desktop failure and a restart, nothing started by itself under `restart: "no"`, exit codes recorded. Left: a deliberate restart with a network whose intent is stopped, to see it stay stopped, and a label changed on a test network and volume to see what Compose does |
| E13 | Offline | A participant is disconnected through the Admin API, and what its validator app does is recorded. The Admin API client and the offline intent are built; the scenario is `e2e/network/offline.qual.ts`, which watches for the validator app reconnecting it by itself and prints `E13:` lines. Not run yet |

Opening later milestones: E7, auth with Keycloak and the Admin API protos, opens M3. E8, traffic basics, opens M5. E9, a second synchronizer in the Canton host, opens M4.

Also in M0: draft the model (`packages/model`, drafted), record fixtures, set up CI for lint, typecheck, unit tests, and the allowlist check.

**Exit.** Findings written. Every `[M0]` tag that M1 or M2 depends on is resolved, and the rest are assigned to the experiment that opens their milestone. The parts of the model M1 and M2 need are reviewed and frozen. Later surfaces freeze when their milestone starts.

### M1. Lifecycle in the shared layout

Headless first, then a network view in the UI. Spec, lock, state, plans, approvals, the operation engine with deadlines and cancel, the sv and validator unit kinds, the shared layout with validation and rollback, pre-flight with the memory model. No file watching, no adoption, and `gc` only lists.

**Exit.** From a machine with only Docker and Node: `up` on `minimal`, add three validators from the UI in one plan and see one restart, park one, restart the daemon and Docker and find the intent kept, remove one after approving its plan, kill the daemon in the middle of a change and watch it resume, add an invalid validator and see the rollback. The `ten-validators` preset comes up on the reference machine. On a second machine, `apply --frozen` with the same spec and lock gives the same lock and the same rendered configuration. The lifecycle and recovery suites pass.

### M2. Deploy and inspect. First release

Seed for parties, users, and DARs. DAR upload. Command submission with JSON arguments, where template and choice names are typed or picked from what the ledger has already shown. Update list per validator. View per party. Transaction tree. Active contracts browser. Read-only topology from the Ledger API: party hosting and the vetting matrix. `sandtable env`. The Admin API is not needed yet.

**Exit.** A developer deploys a DAR, runs a two-party workflow from the UI, and inspects how each party and each validator sees it. They can answer "which participants host this party, and have they vetted my package" without leaving the UI. The ledger suite passes, and the recovery suite now also interrupts seeding.

### M3. Understand

Opens with E7 and with locating and loading the Admin API protos. Privacy view with all four cell kinds. Rights management, with denied cases shown as such. Topology from the Admin API: synchronizer members and the transaction timeline. Forms generated from DAR types. Seed scripts and the script runner. Watch mode, which rebuilds with `dpm` and re-uploads, moved to A4.

**Exit.** The permissions and privacy suites pass.

### A. Apps

The main offering (section 1, item 7). Reworked in v6: an app is a named part of the network, not an example Sandtable hosts.

**What an app is.** The validators that run the app, and the parties, users, and DARs it declares on them, in an app spec kept with the app (section 10.1). A registry is an app: its validator, its admin party, its users, its DARs. A DEX that uses the registry is another app, with its own validator. The traders who use both are not part of either: their wallet validator and their parties are declared in the network spec. A network is composed of the app specs its `sandtable.json` lists, on one synchronizer.

**What the person brings, and what Sandtable gives.** The person brings each app's UI, backend, and scripts, and runs them their own way. Sandtable starts the network from the specs the first time, keeps it matching them afterwards, and gives:

- **Endpoints by app.** Connect groups the validators by app. The connection contract gains an `apps` section: each app with its validators, endpoints, parties, and users, so a template can ask for `{{ apps.registry.parties.registry-admin }}`, and the environment variables carry each app's values under its id.
- **Apps on the network view.** Each app is a named group around its validators, and nodes outside every app sit outside the groups (section 6.8). Selecting an app opens its panel: the file it comes from, its validators with their status and actions, its parties, users, DARs, and its endpoints.
- **Every screen by app.** An app filter in the shell, kept in the address (`?app=registry`, several allowed), applies to Network, Connect, Ledger, Topology, Permissions, Deploy, and Wallet: the app's validators, its parties, its users, its DARs. A transaction whose parties belong to more than one app is marked as one between those apps, so how the DEX settles against the registry shows under both, and as theirs. The CLI's commands take `--app`, and the MCP tools take `app`.
- **The wallet.** The CIP-103 wallet (decision 27) stays, for the dApps the person brings. Its accounts are the seeded users, grouped by app.

**What Sandtable does not do.** It serves no app's UI, runs no app's backend, and holds no guide. v5's app gateway, examples, `sandtable open` with URLs and recent examples, the review step, guides, the call log, and the `apps` commands and tools are removed in A6. The command that starts Sandtable for a folder stays, renamed `sandtable start [folder]`: it checks the network spec and the app specs, starts the daemon, plans bringing the network up, and prints Sandtable's address. When it stops, it says which containers keep running.

**Phases.**

| Phase | Builds | Exit |
| --- | --- | --- |
| A0. Proof | Needs Docker, run by the maintainer. The M1 to M3 qualification suites on a live network, and experiments E15 to E20 (`npm run a0`, `e2e/a0`, `e2e/experiments`). First run 2026-12-02: E15 to E20 answered, except E18's ingest and license; the qualification suites not run yet. E15's gateway, E18's PQS, and E19's licensing app answer questions v6 no longer depends on; their findings stay for the record | Findings written. Every `[A0]` tag resolved or moved |
| A1. Connect | Built. The connection contract: `sandtable env` as a versioned schema, in JSON, dotenv, shell, or rendered into any config file from a template, and written to `.sandtable/<network>/env.json` after every apply. `sandtable token <user> --on <unit>`. A Connect screen per validator. A docs guide for connecting an app | A script and a backend get every value they need from `env` or a template, with nothing copied by hand |
| A2 to A5 (v5) | Built through A4 under v5: `apps` in the spec, the app gateway, `sandtable open` from folders and URLs, the review step, the hello example and template, guides, the call log, and the CIP-103 wallet. Superseded by v6: A6 removes all of it except the wallet. A5, services and payments, is dropped: a person runs their app's services themselves | - |
| A6. App specs | The model change first, reviewed on its own: the network spec `sandtable/v2` and the app spec `sandtable-app/v1`, their schemas, the resolved spec, and the rules of section 10.1. Loading app specs by path and by URL with a sha256, the lock's app records, the revision over every file, the daemon watching them, and changes written back to the file that declares them. `sandtable check` and `sandtable start` for both. Presets, fixtures, and qualification specs rewritten, and `samples/hello` as a network spec and one app spec. The removals listed above, with their docs, commands, and tools | A network composed of two app specs and a validator that belongs to no app comes up with one command. A clash of names or a second synchronizer is refused before anything runs, naming the files. The qualification suites pass on the new specs |
| A7. Apps on the network view | Pan and zoom, independent of the rest, so it can come first. App groups with their names, nodes outside the groups, and the app panel | The sample's apps show as named groups. Zoom and pan work with a mouse, a trackpad, and the keyboard |
| A8. Every screen by app | The app filter in the shell and the address, applied by every screen listed above. Connect grouped by app, and the connection contract's `apps` section. Transactions between apps marked. `--app` in the CLI and `app` in the MCP tools | With a registry, a DEX, and a wallet validator, a settlement shows under both apps, marked as between them, and Connect gives each app's endpoints under its id |

Every capability lands as a feature folder, so it is reachable from the CLI, offered as an MCP tool, and listed in the generated docs reference. Each phase ends with docs that match the code, tests without Docker, and a qualification suite for its live part.

**Exit.** A person writes an app spec for their registry and one for their DEX, each in its own repository, composes them with a wallet validator for traders, and starts the network with one command. They connect their own UIs and backends from Connect, and follow a trade across both apps with the app filter.

### B. Party hosting and namespaces

After milestone A and before M5, which uses it to measure what each extra host costs (section 17).

| Phase | Builds | Exit |
| --- | --- | --- |
| B0. Proof | Experiments on a live network. E21: a party with no contracts hosted on three validators through `Authorize`, with Submission, Confirmation, and Observation and threshold 1, and a transaction each host receives; a threshold above 1 refused for a party that submits. E22: a namespace owned by three validators, a party in it hosted with threshold 1, a contract created, the threshold raised to 2, and a choice the party confirms with two of three hosts | Findings written |
| B1. Hosting | The model change first, reviewed on its own: a seed party gains its other hosts, each with a permission, and a threshold. Checks: the threshold is reachable, a local party with a threshold above 1 has no Submission host, every host has the party's DARs, and `actAs` is granted only on Submission hosts. Seed steps on the owner and each host, probe, act, probe, with no restart. Changing the hosts or threshold of a party with no contracts. A new host for a party that has contracts is refused with the reason | The hosting suite's hosting cases pass |
| B2. Namespaces | The model change: namespaces with their owners and a threshold, and parties that name one. Namespace keys generated on each owner, the delegations, the definition, and the hosting signed by a threshold of owners. The Topology screen lists decentralized namespaces, the DSO's included | The hosting suite passes |

Each phase ends with the spec reference, the seed concept page, and the Topology screen page matching the code.

### M5. Traffic

After milestone B. Opens with E8, partly run on 2026-12-02 (F27). Section 17 in full.

| Phase | Builds | Exit |
| --- | --- | --- |
| T1. Exact | The formula in `features/traffic/shared`, its source in the stack manifest. Each transaction's envelopes from the SV's sequencer on the Ledger screen, member balances over time, and the unattributed rest. CLI and MCP | The traffic suite passes |
| T2. MainNet parameters and price | `stacks/networks/mainnet.json` and the command that refreshes it. Bytes priced in USD and coin, with the free allowance | A snapshot read from a MainNet Scan, or entered by hand with its source |
| T3. Projection | Recipients and sizes recomputed for MainNet, with the bytes per recipient measured on multi-hosted parties. Compared with MainNet's own traffic summaries for a token standard transfer, where Scan publishes them | The comparison and its error written down |
| T4. Workloads and docs | The workload projection, the user page, and the maintainer page | A report shows exact, projected, and priced separately, each projection with its assumptions |

**Exit.** On an idle validator the unattributed rate stays within a stated tolerance of a baseline measured separately. The traffic suite passes on the active stack. Every projection lists its assumptions.

### X. External parties

After M5. Parties whose key Sandtable holds: an Ed25519 key per party, generated with `node:crypto` and kept in the network's state directory, readable by the user only, for local networks only. Allocation through `GenerateExternalPartyTopology` and `AllocateExternalParty`, with confirming and observing hosts and a threshold, declared in the spec like any other hosting. Submission through prepare and execute, signed by Sandtable's wallet once the person approves, with the prepare-time cost estimate shown next to the exact cost. This is how a party with a threshold above 1 submits.

**Exit.** The externalParties suite passes.

### M4. Synchronizers

After milestones B, M5, and X (decision 34). Opens with E9. The synchronizer unit kind, a canvas where links are drawn and deleted, the multi-synchronizer flag, how parties and DARs span synchronizers in the spec, reassignment in the UI.

**Exit.** The multiSync suite passes.

### M6. Packaging and upgrades

Signed and notarized macOS app. `stack-bump` and its scheduled job. Qualification across the supported stacks. User documentation.

**Exit.** A new Splice release becomes a supported stack through one reviewed change opened by automation.

### W. Workflows

Approved by the maintainer on 2026-12-03, with decisions 38 to 44, as the next milestone.

A Daml app is easiest to understand through its workflows: the steps of a trade or a settlement, who acts at each one, which contracts each step creates and consumes, which contracts come in disclosed and from which app, and who sees each part of each transaction. The Ledger screen shows what happened, one transaction or contract at a time, and the transactions around one. Milestone W adds what is meant to happen. A workflow spec describes the steps. Sandtable draws them as a board and matches the network's transactions to them, so a person can follow each run and see where it differs from the design.

**Who writes the spec.** Agents write most workflow specs, and people read the board. The spec is made for a program to write and to check. It names every template, interface, and choice in full, gives each step a stable id, and holds no layout, because Sandtable lays out the board itself. The schema limits a step's title and summary to what fits on the board. The check reports every problem at once with its path and, for a name it cannot find, the closest names in the app's DARs.

**The spec.** A workflow belongs to an app, in a file its app spec lists. A step is one transaction:

```json
{
  "apiVersion": "sandtable-workflow/v1",
  "id": "dvp",
  "app": "dex",
  "title": "Delivery versus payment",
  "roles": ["buyer", "seller", "venue", "cash-registry", "bond-registry"],
  "runs": {
    "interface": "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation",
    "field": "allocation.settlement.settlementRef.id"
  },
  "steps": [
    {
      "id": "buyer-locks",
      "title": "Buyer locks USD",
      "summary": "The buyer allocates USD to the payment leg. The cash registry locks the holdings until the venue settles or the allocation is released.",
      "actor": "buyer",
      "exercise": {
        "interface": "#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory",
        "choice": "AllocationFactory_Allocate"
      },
      "disclosed": [{ "contract": "AllocationFactory", "from": "cash-registry" }],
      "visibleTo": ["buyer", "venue", "cash-registry"],
      "next": ["settle", "buyer-released"]
    }
  ]
}
```

A role names no party: each run binds it to the party that acted in it, so one spec, such as the token standard's DvP, serves any parties. A role whose party is always the same can pin it with `party`, an alias from the seed. A step has a `create` or an `exercise`. `from` names the app whose API serves a disclosed contract. `inside` lists the sub-actions of a step's transaction, each with its own exercise and `visibleTo`, which is where a settlement shows each registry seeing only its own leg. A step with `outcome` ends a run, and is reached by a transaction or by a deadline passing.

**Checks.** Sandtable already reads a DAR's templates, choices, interfaces, and the fields that name signatories and observers. Against those, the check confirms that every name exists, that every choice belongs to the template or interface named, that `next` names steps of the workflow, and that every step can be reached. The DAR reader does not evaluate a choice's controllers, which are Daml expressions, so the spec says who acts, and a run shows who did.

**Matching.** A transaction matches a step when one of its root events is the step's create or exercise. An exercised event names the interface it was exercised through `[V]`, so a spec written against the token standard's interfaces matches any registry's templates. The index already keeps each update's workflow id and the templates it touches (section 8.2). A step named by template finds its candidates there; a step named by interface finds them through the templates that implement the interface, which the DARs say, so the index's headers stay as they are. The match is decided on the update read from the node, as the transaction tree is: its root events against the steps, its other exercises against the legs. When two steps take the same action, lineage places every step after a run's first, and conditions on the first step, `where` (section 10.1), tell the rest apart. A transaction that still matches several steps is listed under each, marked as unplaced, never guessed.

**Runs.** A matched transaction joins a run by the first of these that applies:

1. Its workflow id. A command can carry one, and the transaction returns it to every app that receives it `[V]`. It groups a run only when every submitter sets the same id, which Sandtable's own submissions can do.
2. A field the spec names, read from a contract the step creates or uses. Every token standard allocation carries its settlement's reference in `allocation.settlement.settlementRef.id` `[V]`.
3. Contract lineage: the step consumed a contract that an earlier step of the run created, as the Lineage view follows it.

A transaction that matches a step but no run is listed as unplaced. A read that fails leaves the run's state unknown.

**The screen.** `features/workflows` lists the network's workflows by app. Each opens on a board that pans and zooms with what A7 built in `packages/ui`. A step's panel shows who acts, the choice, what the step creates and consumes, the disclosed contracts and the app that serves each, who is expected to see it, and the sub-actions of its transaction with their own witnesses. A matrix shows, for each role, which steps and sub-actions it acts in, sees, or does not see. The runs are listed with their state: ended in an outcome, waiting for a step, or unknown. A run picked from the list is drawn on the board, with links to the Ledger, Lineage, Privacy, and Traffic views of its transactions. The Ledger screen gains a filter by workflow and run, and a transaction tree names the workflow and step it matched.

**Expected and observed privacy.** For each step of a run, Sandtable compares `visibleTo` with what the privacy view finds on each validator. It marks a role that saw a step the spec leaves out, and a role the spec lists that has no event of the step. The second case keeps the care of section 8.3: a party that only fetched a contract has no event, so the mark carries the same explanation the privacy view gives.

**Disclosed contracts.** A registry's API returns a factory with the disclosed contracts and the choice context to use with it `[V]`, and the spec's `disclosed` says which app serves each one. A transaction read back has no field that marks a contract as disclosed `[V]`, which E25 confirms on a live run. The board shows `disclosed` as the spec states it. Driving a step from the board, with the disclosed contracts fetched from the app that serves them, is left for later.

**For agents.** `workflows_check` reports problems with their paths and the closest names. `workflows_read` returns a workflow as the board shows it. `workflows_runs` returns each run's state and its differences from the spec. `workflows_draft` writes a draft spec from a transaction and the transactions around it, for an agent to name and correct. The spec's field reference is generated from its schema into the docs, so `docs_read` serves it. The CLI has the same commands.

**Model change.** Reviewed on its own before W1, like A6's and B1's: the workflow spec `sandtable-workflow/v1` and its JSON Schema, a `workflows` list of paths in the app spec, and the resolved workflows in the resolved spec. W2's, approved by the maintainer on 2026-12-03: an exercised event names the interface its choice came through, `interfaceId`, or null (`LedgerEvent` in `ledger.ts`), which the codec reads from the JSON Ledger API `[V]`. Matching is a pure package, `packages/workflow-match`, which the Workflows feature and the Ledger feature both use, each reading the specs with `packages/store`, because features never import each other.

**Phases.**

| Phase | Builds | Exit |
| --- | --- | --- |
| W0. Proof | Needs Docker, run by the maintainer, with the DvP sample (decision 44). E23: a command with a workflow id, read back on every participant that sees its transaction. E24: allocations made through the token standard's interfaces on each registry, with the interface id read back. E25: a factory choice exercised with the registry's disclosed contracts, to confirm that the transaction read back does not mark them. E26: the settlement's privacy view, to write down which registry sees which leg | Findings written |
| W1. Spec and board | Built on 2026-12-03: `features/workflows`, `sandtable check` and `sandtable workflows check` and `read`, `workflows_check` and `workflows_read`, the Workflows screen, and the field reference. A spec listed by URL is reported, not downloaded, and run keys' field paths are not checked yet. The model change first. Workflow files loaded and checked against the DARs, the board, the step panel, and the matrix, from the spec alone. `workflows_check`, `workflows_read`, the CLI, and the field reference. The Ledger screen's Workflow view renamed Lineage (decision 43) | A DvP spec in the fixtures draws. Every check has a fixture test, and a wrong name is reported with its path and the closest names |
| W2. Matching | Built on 2026-12-03: `packages/workflow-match`; the Ledger feature matches each unit's indexed updates on request, from where it stopped, and adds a Workflow column, a Workflow and Step filter to Live, `ledger recent --workflow --step`, and a Workflow step line on the transaction tree; the Workflows screen links a workflow and each step to its transactions. Condition field paths are not checked against the DARs yet, and the exit check on the token example is the maintainer's to run. The model change first: `interfaceId` on exercised events. Transactions matched to steps and legs in `packages/workflow-match`, by action, conditions, and lineage; candidates through the templates that implement an interface; the workflow and step on a transaction tree, and the Ledger filter by workflow and step. Checked on the token example's registry, whose transfer, mint, and burn share choices, before the DvP sample (decision 48) | On the token example, every transaction of a transfer, a mint, and a burn names its workflow and step, none is unplaced, and the filter keeps exactly those |
| W3. Runs | Runs grouped by workflow id, field, and lineage, the runs list, a run drawn on the board, `workflows_runs`, and `workflows_draft` | A settled, a waiting, and a released run of the sample show with the right states, and a draft from the settled run lists its steps |
| W4. Expected and observed privacy | The comparison on the board, in the matrix, and in `workflows_runs` | A spec that leaves out a role that saw a step is flagged on the run, and the flag goes once the spec lists the role |

Each phase ends with docs that match the code, tests without Docker, and a qualification suite for its live part.

**Exit.** A person opens a DEX's workflows, follows a DvP from the trade to its settlement across two registries, sees which party saw each leg, and finds the step of a run that differs from the design. An agent writes the spec from the docs and corrects it with `workflows_check` and `workflows_runs`.

### Later

The isolated layout as an option per unit, for nodes to stop, limit, or crash alone. Spare participant slots, so that adding a validator restarts only the Splice host. Fault injection, snapshot and restore, add-on units, more than one SV, read-only attach to a remote validator, party replication for a party that already has contracts, hosted team mode.

## 19. Workstreams

Each workstream owns directories. An agent edits only what it owns, plus tests. Changes to `packages/model` are proposed separately and reviewed by the maintainer or a lead agent.

| ID | Workstream | Owns | Needs first | Done when |
| --- | --- | --- | --- | --- |
| H | Testkit and CI | `packages/testkit`, `fixtures/`, `e2e/`, `tools/checks`, `.github/` | Model | The fixture daemon serves the control API. Fake driver and fake adapters exist. The recorder works. CI runs. Later, one qualification suite per capability |
| B | Runtime driver | `packages/runtime` | Model | Per-unit lifecycle, config resolution, logs, stats, pre-flight, discovery by label, `gc` |
| A | Unit kinds and the shared layout | `units/sv`, `units/validator`, `layouts/shared`, `stacks/`, `presets/` | Model, M0 findings | Both kinds contribute configuration, steps, and probes. The shared layout renders, validates, classifies changes, and rolls back. Snapshot tests of the generated files and the merged config |
| C | Adapter core | `packages/canton-client` transports, actors, errors, conventions | Model, fixtures | JSON and HTTP transports. gRPC arrives with M3. The M1 adapter slice: readiness, onboarding secret, connected synchronizers, identities |
| D | Daemon | `apps/daemon`, `apps/cli`, `packages/store`, the core of `packages/services` | Model, fake driver | Spec and lock I/O, state and journal, operation engine with plans, approvals, deadlines, cancel, and resume, module registry, services, core API, and a CLI that builds its commands from feature descriptions |
| F | UI shell and kit | `apps/web`, `packages/ui` | Model, fixture daemon | Shell, router, data layer, components, canvas primitive |
| G | Feature verticals | One `features/<name>` each, plus that feature's own files under `packages/canton-client`, `packages/services`, and `e2e/`. The synchronizers vertical also owns `units/synchronizer` | C, D, F | Routes, collectors, CLI command descriptions, panel, fixture tests, and the feature's qualification scenario |
| I | Desktop | `apps/desktop` | D, F | Signed app that starts the daemon and opens the UI |
| J | Upgrade automation | `tools/stack-bump` | A, H | Opens a change with a new manifest and qualification results |

A vertical adds its own adapter functions in its own files under `packages/canton-client`, following the conventions C sets. This is what lets adapters arrive with the milestone that needs them instead of all at once.

### Waves

- **Wave 0, serial.** M0.
- **Wave 1, parallel.** H (testkit first), B, A, C, F, and D against the fake driver. Nothing here needs a running network except A's and B's integration tests, which live in `e2e/` like every other test that does.
- **Wave 2.** D integrates A, B, and C. The network vertical builds the network view. Lifecycle and recovery suites. This completes M1.
- **Wave 3, parallel.** Deploy, ledger, and topology verticals. This completes M2.
- **Wave 4, parallel.** Privacy and permissions work, then the synchronizers vertical with `units/synchronizer`.
- **Wave 5, v7.** Milestone B: B1's and B2's model changes reviewed first, then the topology writes in `packages/canton-client`, the seed steps in `units/validator`, and the Topology screen. Then M5's phases, T1 and T2 in parallel, T3 and T4 after. Then X.
- **Wave 6.** I and J.
- **Milestone A under v6.** A6's model change first, reviewed on its own. Then, in parallel: D loads, resolves, and watches the specs, writes the lock, and builds `sandtable start` and the removals; F builds the groups and the app filter in the shell; the connect, ledger, topology, permissions, deploy, and wallet verticals apply the filter; H rewrites the fixtures and qualification specs and writes `samples/hello`. A7's pan and zoom needs nothing first and can start at once.
- **Milestone W, next.** W1 needs no network: its model change is reviewed on its own, and the board is built in `packages/ui` against fixtures alongside it. The DvP sample is written before W2, and W0 is run on it by the maintainer. The workflows vertical builds W1 to W4 in order. Matching arrives with W2 as `packages/workflow-match` (decision 47), and the ledger vertical adds its filter and the label on the transaction tree.

### Rules for every agent

These are mirrored in `AGENTS.md`.

1. Look up Canton and Splice behavior in the pinned upstream files, protos, OpenAPI specs, and docs.canton.network. Do not rely on memory for API shapes.
2. Do not build on a statement tagged `[M0]` until `docs/spike-findings.md` resolves it.
3. Only `packages/canton-client` speaks upstream wire formats. Every adapter call takes an explicit actor.
4. Features never import each other. They use services from their context. Unit kinds never import each other, and never refer to containers or Compose. That belongs to layouts.
5. A feature's `web/` and `server/` never import each other. Shared types go in `shared/`.
6. No new dependency without a dedicated change and an allowlist entry.
7. Every change has tests that run without Docker. Tests that need a network belong to a qualification suite.
8. No upstream version strings outside `stacks/`.
9. No Splice `*-internal` API unless the adapter function is marked unstable and covered by a qualification suite.
10. A reader that fails reports unknown. It never reports absent.
11. Commit only to your own worktree's branch, never to `main`. Never merge or push. The maintainer reviews and merges each branch.

## 20. Risks

| Risk | Mitigation |
| --- | --- |
| Memory on a 16 GB machine | The shared layout, measured at 6.9 GB for an SV and ten validators, and a memory model in pre-flight |
| Postgres reaches its limit | With ten validators and upstream's pools, Postgres used 1.94 of its 2 GB. Smaller pools brought it to 1.53 GB (E14). The Postgres limit is still set when a network is created, sized for its largest planned size, because changing it later restarts Postgres |
| A change restarts every node | One restart per plan, shown with its expected time before it runs. Spare participant slots if it proves too disruptive |
| One bad node stops the shared hosts | Validation before the restart, and rollback to the configuration that last became ready |
| Generated configuration depends on upstream's config keys | The blocks mirror upstream's own role files, which `stack-bump` diffs |
| In the isolated layout, links misroute or go stale | The naming rule checked on the merged config, uplinks that look names up again, hub reachability in the validator probe, and E2 with hub restarts |
| Compose recreates a network or volume | Definitions frozen per unit instance and compared before every `up`. No flag that answers a prompt |
| A container runs against intent | `restart: "no"`, restarts supervised by Sandtable, the `stray` status |
| An operation never finishes | A deadline on every waiting step, cancel, and `stop` and `destroy` ahead of the queue |
| Our overlay and rendered env drift from upstream | Checksums of every upstream file we depend on, the `stack-bump` diff, qualification |
| Bundle SV does not behave as a standalone local network | E1, with LocalNet's `sv` profile as the alternative |
| The synchronizer unit is the least upstream-backed part | It arrives in M4, modeled on upstream's second synchronizer, which already runs inside the shared Canton process. E9 opens that milestone |
| Unauthenticated Admin API | Loopback only, labeled in the UI. The Ledger API requires tokens in the default layout |
| Startup is slow enough to feel broken | Measured in E10. The UI shows per-step progress from the operation journal |
| Disk fills up | Disk in pre-flight, `gc`, image size measured in E10 |
| Scripts are not repeatable | Uncertain state, never rerun automatically, idempotent flag, guidance in docs |
| Admin API protos change between Canton versions | Adapter seam, protos pinned per stack, qualification |
| The traffic formula changes between Canton versions | Its source pinned in the stack manifest, and a suite that compares every envelope's cost with the sequencer's |
| MainNet parameters that are not published | Stated as assumptions on every projection, using Splice's defaults, with the snapshot's date shown |
| A new host for a party with contracts needs replication | Refused with the reason, until replication is planned |
| In-house UI kit and canvas cost more up front | Scope the kit to what the features need, native elements first |
| Generated forms and full template lists need a Daml-LF reader | Not in the first release. JSON arguments, with names typed or picked from templates already seen on the ledger, until M3 |
| Scripts and watch mode need `dpm` and a JVM on the host | Optional. Checked in pre-flight. Everything else works without them |
| Desktop app cannot find `docker` | GUI apps do not inherit the shell path. The driver searches known install locations. M6 |
| A transaction placed in the wrong workflow step or run (W) | A transaction joins a run only by one of decision 41's rules, and each run says which rule grouped it. One that no rule places is listed as unplaced |
| Workflow specs fall behind the app's DARs (W) | Checked on every load and every DAR upload, with the problems shown on the board and returned by `workflows_check` |

## 21. Decisions

Settled by evidence:

1. The default layout shares processes: one for every Canton node, one for every Splice app, one Postgres. An SV and ten validators ran in 6.9 GB.
2. A unit kind describes what a node needs. A layout decides the processes. They are separate interfaces.
3. Overlays are YAML, generated, and upstream files are used unmodified. The spec is JSON.
4. Upstream's `restart: always` is overridden with `no`, and crash restarts are supervised by Sandtable.
5. Upstream's memory defaults are overridden. Heaps get fixed sizes, and the Canton host's heap follows the number of nodes.
6. Upstream files are fetched from the release tag and pinned per file. The 913 MB release bundle is not downloaded.
7. Node code runs from TypeScript sources with no build step, on Node 22.18 or newer.
8. The isolated layout works, including its uplinks and naming rule. It is kept for later, not built first.

Taken by default, cheap to change before M0 ends:

9. Every validator is generated, and upstream's two validator roles are off. Confirmed by E12.
10. A change to the set of nodes is validated, applied with one restart, and rolled back on failure.
11. Run intent lives in state, not in the spec. In the shared layout, a stopped validator is a parked one.
12. State is a JSON file plus a journal. No database.
13. Collectors index headers and fetch bodies on demand.
14. Ledger API through JSON, paged reads first. Admin API through gRPC, from M3.
15. TypeScript everywhere, with `dependency-allowlist.json` as the complete set of dependencies.
16. Web UI served by the local daemon is the web deliverable for v1. Desktop through Electron in M6.
17. One stack, the DevNet one, until M6. After that, the stacks MainNet, TestNet, and DevNet run, per qualified capability.
18. Objects created through the UI or CLI are added to the spec only on request.
19. A network is identified by a generated instance id, not by its name.
20. Network and volume definitions are frozen for the life of a network, and labels go on services only.

Taken for milestone A on 2026-12-01, open to review:

21. Milestone A comes before synchronizers and traffic.
22. Superseded by 28 and 29 (v6). An example declares its apps and guide in its `sandtable.json`. There is no second manifest.
23. Superseded by 32 (v6). App UIs reach the ledger through the app gateway, and never hold a token or an endpoint of their own.
24. Superseded by 32 (v6). Nothing an example brings runs before the person reviews it, and a changed example asks again.
25. Auth stays upstream's shared-secret tokens. An OAuth mode with Keycloak waits for a need.
26. Superseded by 32 (v6). Examples live in their own repositories. Sandtable ships the template, the docs, and one hello example.
27. Sandtable offers an optional CIP-103 wallet for the dApps a person brings (`features/wallet`). Its accounts are the spec's seeded users, and every connection and transaction waits for the person's approval. It is the one place a token travels in a query string: the dApp SDK reads the wallet's events with an EventSource, which cannot set headers, so the wallet's own session token for that dApp, never a ledger token, goes in the event stream's address. It is bound to the dApp's origin, kept only as a hash, revoked on disconnect and when Sandtable stops, and never logged. Approved by the maintainer on 2026-12-02.

Taken by the maintainer on 2026-12-02 for v6, and approved as written:

28. An app is a named part of the network: the validators that run it, and the parties, users, and DARs it declares on them. The people who use an app, and their nodes, are not part of it. A validator belongs to at most one app, and a network may have validators that belong to none.
29. A network spec names the one synchronizer, lists app specs by path or URL, and declares the nodes that belong to no app. An app spec lives with the app.
30. One synchronizer until M4. Every app spec names the network's synchronizer, or the network does not start.
31. Names are unique across the network spec and its app specs. A clash is an error that names both files.
32. Sandtable does not host apps. The app gateway, examples, opening from URLs, recent examples, guides, the review step, and the call log are removed. The person runs each app's UI and backend; Sandtable gives endpoints and views by app. The CIP-103 wallet stays (27).
33. Apps show as named groups on the network view, and every screen can be filtered by app.

Taken for v7 on 2026-12-02, approved by the maintainer. 34 is the maintainer's own:

34. After milestone A: B, party hosting and namespaces; then M5, traffic; then X, external parties; then M4 and M6.
35. Traffic reproduces Canton's cost formula and checks it per envelope against the local sequencer. MainNet figures are projections from a dated parameter snapshot, never shown as measured.
36. Hosting and namespaces are declared in the spec and created with the network. Changing the hosts of a party that has contracts waits for party replication.
37. Sandtable holds the keys of external parties itself, for local networks only.

Taken for milestone W on 2026-12-03, approved by the maintainer:

38. A step of a workflow is one transaction. The sub-actions of that transaction belong to the step, each with its own expected witnesses.
39. Workflow specs live with the app and are listed in its app spec. Agents write them, and the board shows them without editing them.
40. A workflow spec holds no layout. Sandtable lays out the board.
41. A transaction joins a run by its workflow id, then by a field the spec names, then by contract lineage. One that matches no run is listed as unplaced.
42. A workflow's roles name no party. Each run binds them to the parties that acted in it, and a role may pin a seed alias with `party`.
43. The Ledger screen's view of the transactions around one transaction is renamed Lineage, with its route (`/ledger/units/<unit>/updates/<updateId>/lineage`), `sandtable lineage`, and `ledger_lineage`. "Workflow" means only a designed process.
44. The spec, the checks, and the board are built first, against fixtures. A DvP sample, a DEX settling against two registries, is written before W2 needs live transactions.

Taken for W2 on 2026-12-03, approved by the maintainer:

45. A step or a leg may list conditions, `where`, on a field of its choice's argument or of its contract, each one value (`equals`) or several (`oneOf`). They tell apart steps that take the same action. Lineage places the steps after a run's first.

Taken for W2 on 2026-12-03, approved by the maintainer:

46. An exercised event carries the interface its choice came through (`interfaceId`). Candidates for a step named by interface come from the templates that implement it, so the index's headers do not change.
47. Matching is a pure package, `packages/workflow-match`, shared by the Workflows and Ledger features.
48. W2 is checked live on the token example's registry; the DvP sample of decision 44 follows it.

## 22. Questions for the maintainer

Decided on 2026-11-30: Docker Desktop stays at 7.65 GiB, and shared processes are the default layout.

Still open, none blocking:

1. **Minimum hardware for users.** An SV and ten validators fit in 6.9 GB at idle. Is "16 GB of RAM with Docker at 8 GB" the documented minimum, with larger networks needing more?
2. **Restarts on change.** Adding a validator takes every node away for one to two minutes. If that is too disruptive in practice, spare participant slots would limit the restart to the Splice host. Should the spike measure that before M1, or after the first release?
3. **Unauthenticated Admin API.** The Ledger API needs tokens in the default layout, but the Admin API of every node is open on loopback, as upstream ships it. Acceptable for a local tool?
4. **License** for this repository.
5. **Where opened examples live.** No longer asked: v6 removes opening examples. Answered by default in phase A4, pending the maintainer: a git URL or spec URL is cloned or downloaded into the Sandtable home, `~/Sandtable/examples/<name>` (the repository's name, with `-<ref>` for a `#<ref>`), next to the download cache by sha256 and the recent list. `SANDTABLE_HOME` moves the home, and `--into <folder>` picks the folder for one example. A folder is always opened where it is. Changing the default later only moves where new clones go.
6. **Reusing CN Quickstart.** No longer asked: v6 drops the licensing example. Its license decided whether the licensing example could reuse its code, or only point at it.
7. **Tagging a node with an app (v6).** A validator outside every app, such as the traders' wallet validator, could name the apps it serves, so that filtering by the DEX includes it while the network view keeps it outside the DEX's group. Is that wanted, or does a node outside every app show only under "no app"?
8. **The start command (v6).** `sandtable start [folder]` replaces `sandtable open` for a local folder. Is the name right, or should `open` stay?
9. **The hello sample (v6).** `samples/hello`, a network spec and one app spec, replaces the hello example for the docs and the qualification suites, which run on a copy of it today. Keep it, or write a new sample, such as a registry and a DEX?

10. **MainNet parameters (v7).** May the maintainer command that refreshes MainNet's traffic parameters call a public MainNet Scan, and which one? If none answers without an allowlist, the snapshot is entered by hand from a Scan the maintainer can reach.
11. **Party replication (v7).** A new host for a party that already has contracts needs its contracts exported and imported. Plan it, or keep it refused?

12. **Where milestone W goes.** Answered on 2026-12-03: it is the next milestone.
13. **Two meanings of "workflow" (W).** Answered on 2026-12-03: the existing view is renamed Lineage (decision 43).
14. **Roles and parties (W).** Answered on 2026-12-03: bound from each run, with an optional pinned alias (decision 42).
15. **Ready-made specs (W).** Ship the token standard's flows, a transfer, a two-step transfer, and a DvP through allocations, as specs written against its interfaces, for any app spec to list?
16. **A sample for W0 and the suites (W).** Answered on 2026-12-03: the board comes first, and the DvP sample is written before W2 (decision 44). Where it lives is still open: `samples/`, or the token example's repository.

## Appendix A: evidence log

All on 2026-11-30.

| What | How | Outcome |
| --- | --- | --- |
| Upstream compose for validator, SV, and LocalNet | Read in full from `canton-network/splice` tag `0.10.3`: `cluster/compose/validator` (compose, optional files, `.env`, `start.sh`, `stop.sh`, nginx config), `cluster/compose/sv` (compose, `.env`, `start.sh`, nginx config), `cluster/compose/localnet` (compose, resource constraints, env, Canton and Splice configs for sv and app-provider, console bootstrap script) | Section 4 |
| Compose merge behavior | `docker compose config` on Compose 5.3.1 with a self-written reproduction of the upstream file's shapes. No containers started | Section 6.3 |
| Compose and Docker semantics | Docker's Compose reference and restart policy documentation | Sections 6.4 and 7.8 |
| Running TypeScript without a build | On Node 22.18.0: two npm workspace packages, one exporting `.ts` sources, a test importing it, run with `node --test` | Passed |
| Node built-ins | Checked in Node 22.18.0 | `fetch` and `WebSocket` are global, `EventSource` is not, `node:sqlite` loads |
| JSON Ledger API | The OpenAPI document (version 3.7.5) published on docs.canton.network: paths, right names, transaction, checkpoint, and party allocation fields | Section 4 |
| Admin API services | The Admin API reference on docs.canton.network | Section 4 |
| Traffic rules and parameters | The synchronizer traffic page on docs.canton.network | Section 4 |
| Versions | The version compatibility dashboard on docs.canton.network | Section 4 |
| Reference machine | System and Docker client queries. The Docker daemon was not running and its settings file was not readable | Section 3 |
| Existing tools | Public repositories and pages, read not run | Section 5 |

| Bundle and image sizes | An HTTP HEAD on the release bundle, and registry manifests for the ARM64 images. Nothing pulled | Section 4 |
| Units against the real upstream files | The spike scripts in `e2e/spike` render the sv and validator units and resolve them with `docker compose config` against the pinned upstream files. Both pass the unit rules and the static half of the linking rule. Details in `docs/spike-findings.md` | Sections 6.2 and 6.4 |

| Live runs on the reference machine | E1 in full, E2 with one validator including a stop and start of the hub and of the validator, and the sv part of E10 | Section 3, 6.4, 7.8, and `docs/spike-findings.md` |

| Validators in shared processes | Upstream LocalNet's files unmodified for the SV and one validator, with five and then nine more validators added through the `app-user` include slot. Memory read from Docker and from each JVM after a collection | Sections 3 and 6.2 |
| Postgres connections and read paths | E14: the indexer setting read from the Canton jar with `javap`, then applied to ten validators. E6: a tap and a transfer offer through the wallet API, read from four participants | Sections 3, 8, and 14 |
| Interrupted, failed, parked, and removed validators | E4, E5, and the parking half of E13 on the E12 network, each checked through the Ledger API, Scan's license list, and the database list | Sections 6.7 and 7.5 |
| Every validator generated | E12: upstream LocalNet with both validator roles off, the SV and three generated validators from one description, run twice | Sections 3 and 6.2 |
| Naming with skeleton validators | Three skeleton validators next to the real SV and a real validator, asked from inside what each name resolves to. A negative control links two skeletons the upstream way | Section 6.4 |

Still not run: two real validators together, a Docker restart, and E4 to E6.

For v7, on 2026-12-02:

| What | How | Outcome |
| --- | --- | --- |
| Traffic formula and who pays | `digital-asset/canton` tag `v3.7.4`: `EventCostCalculator`, `GroupAddressResolver`, `TrafficConsumed`, `SequencerRateLimitManagerImpl`, `SubmissionRequestType`. `canton-network/splice` tag `0.10.3`: `SvAppConfig`, `DecentralizedSynchronizer.daml`, `AmuletRules.daml`, Scan's OpenAPI. The docs' synchronizer traffic page and Splice 0.5.11 release notes. The pinned protos for the traffic parameters and the sequencer's traffic inspection service | Section 4, F28 |
| Traffic on a live network | The token example on a Sandtable network: the local Scan's `GET /v1/dso`, `paidTrafficCost` from each account's transactions, and the SV's sequencer's `GetTrafficSummaries` by record time | Section 4, F27 |
| Hosting, thresholds, namespaces, external parties | docs.canton.network: party management, multi-hosting, external party onboarding, error codes, and the Canton 3.7.3 release notes. The pinned protos for `Authorize`, `GenerateSigningKey`, `ListDecentralizedNamespaceDefinition`, `PartyToParticipant`, and external party allocation | Section 4 |

For milestone W, on 2026-12-03:

| What | How | Outcome |
| --- | --- | --- |
| Workflow ids | docs.canton.network: the gRPC Ledger API reference's `Commands.workflow_id`; the Ledger API pages on command submission, which say the workflow id is returned with the resulting transaction to every application that receives it; and the JSON Ledger API reference for `POST /v2/updates/get-updates-page`, whose transaction carries `workflowId` | Milestone W, E23 |
| The interface of an exercise | The JSON Ledger API reference for `POST /v2/updates/get-updates-page`: an exercised event's `interfaceId` names the interface that defines the choice, when the choice is inherited | Milestone W, E24 |
| Disclosed contracts in a transaction read back | The same reference. Disclosure appears only in a filter's `created_event_blob` option, and no field of a transaction or event marks a contract as disclosed | Milestone W, E25 |
| Token standard allocations | docs.canton.network: the CIP-56 reference for `AllocationFactory_Allocate`, `Allocation_ExecuteTransfer`, `Allocation_Cancel`, `Allocation_Withdraw`, and who controls an allocation; the `Splice.Api.Token.AllocationV1` reference for `AllocationView.allocation`, `AllocationSpecification.settlement`, `SettlementInfo.settlementRef`, and `Reference.id`; and the token standard deep dive, where a registry returns `factoryId`, `disclosedContracts`, and `choiceContextData` for a factory, and the factory's package is `splice-api-token-allocation-instruction-v1` | Milestone W |

## Appendix B: how the external review was handled

| Finding | Outcome | Where |
| --- | --- | --- |
| P1. The overlay strategy needs a working proof | Confirmed. Ports are appended, `!override` is needed, and it has no JSON form. The name collision is real in the upstream files, and the documented opt-out is rejected by Compose 5.3.1 | 6.2 to 6.4, E2 |
| P1. The spec cannot express the lifecycle | Accepted | 7.1 to 7.4, 7.7 |
| P1. Reconciliation needs durable records and seed semantics | Accepted | 7.5, 7.6 |
| P2. Ledger collection needs a correctness contract | Accepted | 8 |
| P2. Reproducibility and qualification are overstated | Accepted | 15, 16 |
| P2. Monthly traffic estimates need a stronger method | Accepted | 17 |
| P2. Workstreams are split by folder, not by dependency | Accepted | 19 |
| Upstream check: validator memory limits of 20 GB and 8 GB | Confirmed. Both are variables | 3 |
| Upstream check: the SV compose founds its own network | Confirmed statically | 4, E1 |
| Stronger M0 exit gate | Accepted | 18 |
| Smaller first release | Accepted, keeping read-only topology and vetting views | 1, 18 |

Found in addition during this pass:

1. The reference machine has 16 GB of RAM, and a unit per node means 11 JVMs for three validators.
2. Upstream's `restart: always` would undo a stop on Docker restart and start the network at every login.
3. Upstream's own local-SV link has the same name collision as soon as there is more than one validator.
4. The Compose reference documents an attribute that would have solved the collision, and the installed Compose rejects it.
5. With auth disabled, validators accept requests with no token at all, and the SV has no auth. This shapes the permissions feature and the security section.
6. The Ledger API has paged read endpoints, so collectors do not need streams to be correct.
7. The paid traffic cost is on transactions as well as completions, and Scan exposes consumed totals per member.
8. Vetting can be read and changed through the Ledger API.
9. A second synchronizer needs a feature flag on the participant's trust certificate for every synchronizer it is connected to.
10. Our renderer replaces upstream's `start.sh`, so that script must be tracked for changes like the compose files.
11. Node on the reference machine runs TypeScript directly, which removes the build step.
12. Free disk on the reference machine is limited, so disk is budgeted and checked.

### Second review, of v3 itself

An independent reviewer was asked to break v3, with the upstream files, Docker's source, and the API specs at hand. It ran nothing. Its factual corrections were re-checked before use.

| Finding | Outcome | Where |
| --- | --- | --- |
| `on-failure` restarts stopped containers when Docker restarts, by a reading of the engine's source | Accepted. Policy is now `no`, with restarts supervised by Sandtable | 6.2, 7.8, E3 |
| An uplink pins a hub address and dies if the hub is down at start | Accepted. Uplinks look names up at run time, hubs resume first, leftovers are removed, E2 cycles the hub | 6.4, E2 |
| A started destructive step is bound to nothing once the spec changes | Accepted. Condemned instances | 7.4, 7.7 |
| A network's identity is only its name | Accepted. Generated instance id in state and labels. Adoption deferred and said so | 7.1, 7.8 |
| Compose recreates networks and volumes whose definition changes | Accepted. Definitions frozen, compared before `up`, labels on services only | 6.2 |
| What Compose runs is not bound to the lock | Accepted. Minimal environment was already there. Images are verified after pull instead of overridden per service | 6.2 |
| "Does not see" can be wrong: eviction, fetch-only informees, validators linked later | Accepted. Evidence comes from the node, the cell is reworded to "no events" | 8.3 |
| Operations can hang with nothing marked failed | Accepted. Deadlines, cancel, a guard that detects a dead daemon | 7.4 |
| Rows of the repeat-safety table were wrong | Accepted. The secret is kept, not blanked. Party and bootstrap probes fixed | 7.5 |
| The LocalNet fallback breaks the uplink assumptions | Accepted. Described as a large change, and E2 runs against whichever sv build wins | 3, 18 |
| The linking test checked our own description | Accepted. Checked on the merged config. Uplink names include the unit id. Name lengths capped | 6.4, 10.1 |
| The correlation key can collide with topology updates | Accepted. The kind is part of the key, and E6 tries `updateId` first | 8.3 |
| Exit criteria that cannot be met or cannot fail | Accepted. Seeding recovery moved to M2, the traffic criterion replaced, scripts placed in M3 | 16, 18 |
| Hand edits and UI write-back | Accepted with a different fix. Edits never act by themselves, and UI-created objects reach the spec only on request | 7.4, 7.6 |
| Port offsets and `portBase` | Accepted | 6.5 |
| Factual slips: a missing right, a deprecated endpoint, the helper's extra network, cost not visible to a participant-wide read | Accepted after re-checking each | 4, 8.2, 14 |
| Ownership gaps and naming clashes | Accepted | 9, 13, 19 |
| Too much in M0 to M2 | Mostly accepted. The Admin API, strict auth, traffic, and the second synchronizer open their own milestones. A simple network view stays in M1, because seeing and changing nodes is the point of the tool. Only link drawing waits for M4 | 18 |
