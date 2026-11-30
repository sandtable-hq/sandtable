# Canton Workbench: build plan

Working name only. Rename freely.

Status: draft v2, 2026-11-30. Items marked **[verify in M0]** come from memory, inference, or third-party READMEs and have not been checked against a running network.

Changes in v2: survey of existing tools (section 4), one Compose project per node with add and remove at runtime (section 5), strict dependency policy and a reduced stack (section 8), feature modules as self-contained folders (section 9).

## 1. What we are building

A local development environment for Canton Network applications with a UI on top. A developer describes a network in one file (validators, synchronizers, parties, users, DARs), brings it up with one action using the real Splice and Canton images, adds and removes nodes while it runs, and inspects and manipulates everything a Canton app developer needs to understand:

1. **Network**: run validators and synchronizers in different setups, reproducibly. Add, stop, and remove nodes from the UI.
2. **Topology**: topology transactions per synchronizer and per validator, party hosting, package vetting.
3. **Ledger**: transactions and active contracts as projected to a party or a validator, with transaction trees.
4. **Permissions**: parties, users, and rights (act-as, read-as, admin) per validator.
5. **Deploy**: upload DARs, run scripts, submit commands against the network.
6. **Traffic**: measure and estimate synchronizer traffic consumption per transaction and per node.

It ships as a web UI served by a local daemon, and later as a macOS desktop app wrapping the same two pieces.

### Non-goals for v1

- Simulating Canton. Every behavior shown comes from real nodes.
- Production or DevNet node operations. Attaching read-only to a remote validator is a later extension.
- Replacing the Splice wallet, Scan, or SV UIs. We link to them.
- Windows and Linux desktop builds. The daemon and web UI should run there anyway.

## 2. Principles

1. **Real infrastructure, thin orchestration.** We use upstream compose files and images and call upstream APIs. We do not fork or patch Splice or Canton.
2. **One node, one unit.** Every node is its own small Compose project on a shared Docker network. Adding or removing a node touches only that project.
3. **One declarative spec.** The network is defined by a `NetSpec` file that can be committed, diffed, and shared. The UI edits that file and the daemon reconciles the running network to it.
4. **Modules behind interfaces.** Node kinds and features are self-contained folders that register through two small interfaces. The core knows nothing about any specific one.
5. **Few dependencies.** Only large, long-established libraries, and only where needed. Everything else is a small in-house module. See section 8.
6. **Version changes are data.** A Splice/Canton/SDK version is a `StackManifest` file. Upgrading means adding a manifest and passing the conformance suite.
7. **Headless first.** Every capability works from the CLI and the daemon API before it gets a screen.

## 3. Upstream ground truth

Checked against docs.canton.network on 2026-11-30.

| Fact | Value |
| --- | --- |
| Versions on MainNet | Splice 0.10.1, Canton 3.7.2, Daml SDK 3.7.1, dpm 1.1.3 |
| Versions on DevNet | Splice 0.10.3, Canton 3.7.4, Daml SDK 3.7.3 |
| Version source | `/shared/version-compatibility-dashboard` in the docs lists the pairings per network |
| Splice release bundle | `<version>_splice-node.tar.gz` contains official Docker Compose deployments for a validator and for an SV, each with `start.sh` and `stop.sh`. Also `<version>_openapi.tar.gz` |
| Upstream LocalNet | Compose module in `digital-asset/cn-quickstart` at `quickstart/docker/modules/localnet`. Fixed roles sv, app-provider, app-user. All participants share one `canton` container and all Splice apps share one `splice` container. A `multi-sync` profile adds a second synchronizer (`app-sequencer`, `app-mediator`) |
| LocalNet auth | HS256 JWT, secret `unsafe`, audience `https://canton.network.global`, subject `ledger-api-user`. Keycloak optional |
| Admin API | gRPC only. Services include `TopologyManagerReadService`, `TopologyManagerWriteService`, `PackageService`, `PartyManagementService`, `SynchronizerConnectivityService`, `TrafficControlService`, and status services for participant, sequencer, and mediator |
| Ledger API | gRPC and JSON (OpenAPI plus AsyncAPI for streams) |
| Splice HTTP APIs | `*-external` specs aim for backward compatibility. `*-internal` specs can change without notice |
| Extra synchronizers | A participant can connect to several synchronizers. Bootstrap through the Canton console (`bootstrap.synchronizer`), connect through `SynchronizerConnectivityService.ConnectSynchronizer` |
| Traffic signals | `paid_traffic_cost` on Ledger API completions. Cost estimate on `interactive-submission/prepare` (docs quote roughly 10% variance). Scan `/v0/domains/{domain_id}/members/{member_id}/traffic-status`. Sequencer log lines from `TrafficConsumedManager` keyed by trace id |

## 4. Existing tools

Surveyed 2026-11-30 from public repos and pages. None was run.

| Tool | What it is | Topology | Container layout | Notes |
| --- | --- | --- | --- | --- |
| Canton Builder Tool (`canton-network-devs/Canton-Builder-Tool`, Canton Foundation DevRel) | Bash CLI: `canton builder start`, `deploy`, `token`, `validator add/start/stop/rm` | Built-in sv, app-provider, app-user, plus any number of named custom validators added and removed at runtime | Built-ins run in upstream LocalNet's shared `canton` and `splice` containers. Each custom validator is its own Compose project made from the Splice release bundle's validator compose plus a small overlay | No LICENSE file. `.env.example` pins Splice 0.6.11. No synchronizer commands. No UI of its own |
| `peacefulstudio/canton-localnet` | Go CLI plus test fixtures, config in `canton-localnet.yaml` | One SV plus up to four validators in five fixed, named slots. Multi-sync flag | Shared `canton` and `splice` JVMs for all slots. Splice compose modules vendored | Apache-2.0. Splice 0.10.3. Topology changes need edit and restart. Schema marked preview |
| `BootNodeDev/canton-barebones` | Node CLI over unmodified Splice LocalNet with overlays | SV plus the two upstream slots, each toggled on or off | Shared `canton` and `splice` containers | Apache-2.0. Splice 0.10.2, bumped by Renovate. Changes apply on next start |
| Canton DevKit (Bit Dynamics) | Local network with a web dashboard, shown in a workshop | Two participants and one SV, as described | Unknown | DAR upload, contract and transaction browsing, snapshot and restore. No public repo or docs found |

### What this means for us

- **The Builder Tool is the add-and-remove tool, and it proves the pattern we want.** A custom validator there is: render an env file, request an onboarding secret from the local SV (`POST /api/sv/v0/devnet/onboard/validator/prepare`), then `docker compose -p validator-<name> up -d` using the official validator compose with an overlay that attaches it to the shared network. Stop keeps volumes. Remove runs `down -v`. This answers the earlier open question of whether a fourth validator can be added by config alone.
- **We do not depend on any of these tools.** All are small and recent, which the dependency policy rules out. The Builder Tool has no license, so its code cannot be copied. The other two pack nodes into shared JVMs, which is the opposite of one node per unit.
- **We adopt the pattern and go one step further.** Every validator is a standalone unit, including the ones upstream LocalNet treats as built-in, and synchronizers are units too.
- **Canton DevKit is the closest product.** It appears to cover DAR upload and a basic explorer. Nothing found suggests configurable topology, topology and vetting views, a privacy view across validators, or traffic estimation. Worth a second look once it has public docs.

## 5. Network model: units

A **unit** is one node and its private dependencies, run as its own Compose project named `wb-<network>-<unit>`. All units of a network join one external Docker network and find each other by DNS name. A unit's compose stays small: the upstream compose file for that node plus one generated overlay for ports and network.

| Unit kind | Contains | Built from | Status |
| --- | --- | --- | --- |
| `sv` | SV app, Scan, sequencer, mediator, participant, Postgres. Provides the Splice global synchronizer with Amulet and traffic rules | Splice release bundle SV compose. Fallback: upstream LocalNet with only the `sv` profile | **[verify in M0]** that the bundle's SV compose works as a standalone single-SV network |
| `validator` | Participant, validator app, Postgres, optional wallet and ANS UIs | Splice release bundle validator compose plus overlay | Pattern proven by the Builder Tool |
| `synchronizer` | Sequencer, mediator, Postgres, one-shot bootstrap container | Our own small compose using the Canton images, modeled on upstream `multi-sync` | **[verify in M0]** |
| `keycloak`, `pqs`, `observability` | Optional add-ons | Upstream modules | Later |

### Lifecycle

| Action | What happens | Other units |
| --- | --- | --- |
| Add validator | Render unit directory, get onboarding secret from the SV, `compose up`, wait for readiness, apply seed (parties, users, DARs) | Untouched |
| Stop / start validator | `compose stop` / `compose up`. Volumes kept | Untouched |
| Remove validator | `compose down -v`, delete unit directory | Untouched. Its topology transactions and party hostings stay on the synchronizer, and the UI shows the node as departed |
| Add synchronizer | Bring up the unit, bootstrap it, then connect the chosen validators through the Admin API | Selected validators gain a connection. No restarts |
| Connect / disconnect validator and synchronizer | Admin API call only | No container change |
| Remove synchronizer | Disconnect validators, then `compose down -v` | Contracts assigned to it are lost. The UI warns first |
| Remove SV | Refused while other units depend on it. Reset tears down the whole network | |

The daemon runs a **reconciler**: it compares the NetSpec with the running units and performs the add, remove, connect, and seed steps needed to make them match. A UI action edits the spec and triggers reconciliation, so the spec and the network cannot drift apart.

### In the UI

A network canvas shows synchronizers and validators as nodes and connections as edges, with live health. From it: add validator, add synchronizer, draw or delete a connection, start, stop, remove, open logs, copy endpoints and tokens. Every destructive action states what is lost before it runs. A memory estimate is shown before adding a node.

## 6. Architecture

```mermaid
flowchart TB
    subgraph Clients
        UI[Web UI]
        DESK[Desktop shell]
        CLI[CLI]
    end

    subgraph Daemon[Control plane daemon]
        API[Control API]
        REC[Reconciler]
        REG[Module registry]
        STORE[(Store)]
    end

    subgraph Modules
        UNITS[Unit kinds: sv, validator, synchronizer]
        FEATS[Features: network, topology, permissions, ledger, deploy, traffic]
    end

    subgraph Core[Core packages]
        RUN[Runtime driver]
        ADPT[Canton and Splice adapters]
    end

    subgraph Net[Docker network, one Compose project per unit]
        SV[sv unit]
        V1[validator unit]
        V2[validator unit]
        SY[synchronizer unit]
    end

    UI --> API
    DESK --> UI
    CLI --> API
    API --> REG
    REG --> UNITS
    REG --> FEATS
    REC --> UNITS
    UNITS --> RUN
    FEATS --> ADPT
    FEATS --> STORE
    RUN --> Net
    ADPT --> Net
```

### Two interfaces carry the modularity

```ts
// One per node kind. Lives in units/<kind>.
interface UnitKind {
  kind: string;
  render(unit: UnitSpec, net: NetContext, stack: StackManifest): RenderedUnit; // files for one Compose project
  join(unit: RunningUnit, net: NetContext): Promise<void>;    // onboarding, bootstrap, connections
  leave(unit: RunningUnit, net: NetContext): Promise<void>;
  health(unit: RunningUnit): Promise<Health>;
  endpoints(unit: RunningUnit): Endpoints;                     // ledger, admin, validator, UI URLs
}

// One per feature. Lives in features/<name>.
interface FeatureModule {
  name: string;
  routes: Route[];                 // control API endpoints under /api/<name>
  collectors?: Collector[];        // background ingestion into the store
  panel: PanelDescriptor;          // UI entry: nav item and lazy-loaded screen
}
```

A new node kind or a new feature is a new folder that implements one of these. Nothing else changes.

### Layers

- **Contracts** (`packages/contracts`): NetSpec, StackManifest, domain model, and the two interfaces above. The only package everything depends on.
- **Runtime driver** (`packages/runtime`): runs `docker compose` for one unit at a time. Lifecycle, health, logs, port allocation, shared network, runtime detection (Docker Desktop, OrbStack, Colima).
- **Adapters** (`packages/canton-client`): the only code that speaks upstream wire formats. Ledger API over JSON, Admin API over gRPC, Splice apps over HTTP. Returns domain model types.
- **Store** (`packages/store`): in-memory indexes behind a small interface, rebuilt from the nodes on daemon start. The ledger is the source of truth, and local networks are small. Persistence can be added behind the same interface if needed.
- **Daemon** (`apps/daemon`): HTTP server, reconciler, module registry. Binds to 127.0.0.1 and requires a per-session token, since it controls Docker and holds admin credentials.
- **Web UI** (`apps/web`): shell that mounts feature panels. Talks only to the control API.
- **Desktop** (`apps/desktop`): Electron shell. The daemon runs in Electron's main process, so there is no second binary.

## 7. Contracts

Written first, in M0, and changed only through reviewed contract PRs.

### 7.1 NetSpec

JSON, so no parser dependency is needed and Docker Compose reads our generated overlays directly. A JSON Schema is emitted for editor validation.

```json
{
  "apiVersion": "workbench/v1",
  "name": "two-bank-demo",
  "stack": "splice-0.10.3",
  "units": [
    { "id": "global", "kind": "sv", "traffic": { "preset": "mainnet-like" } },
    { "id": "private-1", "kind": "synchronizer" },
    { "id": "bank-a", "kind": "validator", "connects": ["global", "private-1"], "walletUi": true },
    { "id": "bank-b", "kind": "validator", "connects": ["global"] }
  ],
  "runtime": { "portBase": 20000 },
  "seed": {
    "parties": [
      { "hint": "alice", "on": "bank-a" },
      { "hint": "bob", "on": "bank-b" }
    ],
    "users": [
      { "id": "alice-app", "on": "bank-a", "rights": [{ "actAs": "alice" }] }
    ],
    "dars": [
      { "path": "./.daml/dist/app-1.0.0.dar", "on": ["bank-a", "bank-b"] }
    ],
    "scripts": [
      { "dar": "./.daml/dist/app-scripts-1.0.0.dar", "name": "Setup:init" }
    ]
  }
}
```

- Ports are allocated per unit from `portBase` and recorded in the rendered unit directory.
- A `netspec.lock` file records resolved image digests, so a spec reproduces the same network on another machine.
- Presets shipped in the repo: `minimal` (sv and one validator), `three-validators` (the upstream LocalNet shape), `two-validators-private-sync`.

### 7.2 StackManifest

```json
{
  "id": "splice-0.10.3",
  "splice": "0.10.3",
  "canton": "3.7.4",
  "damlSdk": "3.7.3",
  "protocolVersion": 37,
  "bundle": {
    "url": "https://github.com/digital-asset/decentralized-canton-sync/releases/download/v0.10.3/0.10.3_splice-node.tar.gz",
    "sha256": "..."
  },
  "openapi": {
    "url": "https://github.com/digital-asset/decentralized-canton-sync/releases/download/v0.10.3/0.10.3_openapi.tar.gz",
    "sha256": "..."
  },
  "cantonProtos": "[verify in M0] where the Admin API protos for this Canton version are published",
  "capabilities": { "trafficEstimate": true, "externalParties": true }
}
```

### 7.3 Domain model

Our own stable types, independent of upstream wire formats: `Unit`, `Synchronizer`, `Connection`, `Party`, `PartyHosting`, `User`, `Right`, `Package`, `VettingState`, `TopologyTransaction`, `Update`, `Event`, `Contract`, `TrafficSample`, `TrafficBalance`.

### 7.4 Control API

Plain JSON over HTTP, with Server-Sent Events for live streams. Each feature module owns its routes under `/api/<feature>`. Request and response types live in `packages/contracts` and are shared by the daemon, the UI, and the CLI.

## 8. Dependencies and stack

### Policy

1. Prefer the platform: Node built-ins and browser APIs.
2. A dependency is allowed only if it has been widely adopted for years, is actively maintained, and replacing it in-house would be a real project. Official upstream libraries count.
3. Anything small or recent is written in-house as a module behind an interface.
4. Adding a dependency needs its own PR with a justification. CI fails if `package.json` gains a package that is not on the allowlist.

### Allowlist

| Dependency | Used for | Why not in-house |
| --- | --- | --- |
| TypeScript | Language | |
| React, React DOM | UI | |
| Vite, `@vitejs/plugin-react` | UI build and dev server | Build tooling |
| `@grpc/grpc-js`, `@grpc/proto-loader` | Canton Admin API | Official gRPC implementation. Pure JavaScript. Loads `.proto` files at runtime, so no codegen toolchain |
| zod | NetSpec and API boundary validation, emits JSON Schema | One library gives types, runtime checks, and schema. Could be replaced by hand-written validators if you want it gone |
| Electron | macOS desktop shell | Keeps the desktop app in TypeScript with no second toolchain |
| ESLint, Prettier | Lint and format | Dev only |
| Playwright | UI end-to-end tests | Dev only |

### Built in-house instead

| Need | Approach |
| --- | --- |
| HTTP server and routing | `node:http` with a small router |
| Live updates | Server-Sent Events, `EventSource` in the browser |
| Typed API client | Thin `fetch` wrapper over shared types |
| UI data cache | Small store using `useSyncExternalStore` |
| UI routing | Small history-based router |
| UI components | `packages/ui` on native elements (`dialog`, popover), CSS modules, CSS variables for theming |
| Network canvas and charts | SVG. Networks have tens of nodes, not thousands |
| Splice and Ledger HTTP clients | Hand-written narrow types for the endpoints we use, checked by fixtures and the conformance suite |
| JWT minting | `node:crypto` |
| CLI parsing | `node:util` `parseArgs` |
| Unit tests | `node:test` |
| Monorepo | npm workspaces and TypeScript project references |
| Containers | Shell out to `docker compose` |
| Store | In-memory maps behind an interface |

## 9. Repository layout

```
apps/
  daemon/            HTTP server, reconciler, module registry
  web/               UI shell that mounts feature panels
  desktop/           Electron shell
  cli/               thin client over the control API
packages/
  contracts/         schemas, domain model, UnitKind and FeatureModule interfaces
  runtime/           docker compose driver, one unit at a time
  canton-client/     adapters for Ledger API, Admin API, Splice APIs
  store/             in-memory indexes
  ui/                in-house components, canvas, charts
units/
  sv/
  validator/
  synchronizer/
features/
  network/           server routes, collectors, and UI panel in one folder
  topology/
  permissions/
  ledger/
  deploy/
  traffic/
stacks/              one StackManifest per supported version
presets/             ready-made NetSpec files
fixtures/            recorded API responses per stack
e2e/                 conformance suite
tools/stack-bump/    upgrade automation
docs/
AGENTS.md            conventions every agent follows
```

## 10. Feature to data source map

| Feature | Source | Notes |
| --- | --- | --- |
| Node health | Admin API status services, validator readiness endpoint | |
| Synchronizer connections | `SynchronizerConnectivityService`, Ledger API connected synchronizers | |
| Topology transactions and mappings | `TopologyManagerReadService`, per store (authorized and each synchronizer) | Namespace delegations, key mappings, party-to-participant, trust certificates, sequencer and mediator state, dynamic parameters |
| Vetting matrix (package by participant by synchronizer) | `TopologyManagerReadService` vetted packages, `PackageService` | Flag packages a transaction needs that a hosting participant has not vetted |
| DAR upload, vet, unvet | `PackageService` | |
| Parties | Ledger API party management, party-to-participant topology | External parties later |
| Users and rights | Ledger API user management | Right names beyond act-as, read-as, and participant admin **[verify in M0]** |
| Token minting | Local HS256 signing | UI offers copyable token and curl snippets |
| Ledger projection per party | JSON Ledger API updates stream and active contracts, filtered by party | |
| Ledger projection per validator | Same, with a participant-wide filter | Required right **[verify in M0]** |
| Transaction tree | Updates in ledger-effects shape | |
| Privacy view | Same update id fetched from every validator, compared by witness | Shows what each party and validator can and cannot see |
| Command submission | JSON Ledger API submit-and-wait | Forms generated from DAR type information |
| Actual traffic per transaction | `paid_traffic_cost` on completions | Submitter side only |
| Traffic estimate before submit | `interactive-submission/prepare` cost estimation | |
| Traffic balance per member | `TrafficControlService`, Scan traffic-status | |
| Traffic per member including confirmers | Sequencer `TrafficConsumedManager` log lines by trace id | Log scraping is brittle. Keep it behind one adapter function |
| Cost projection | Traffic price and base rate parameters from Scan and synchronizer parameters | Bytes to USD to CC under LocalNet or MainNet-like parameters |

## 11. Milestones

### M0. Spike and contracts (serial, one agent with you reviewing)

Output is `docs/spike-findings.md`, the scaffolded monorepo, and the contracts package.

Questions the spike must answer:

1. Does the Splice release bundle's SV compose run as a standalone single-SV network that validators can onboard to? If not, use upstream LocalNet with only the `sv` profile as the `sv` unit.
2. Reproduce the Builder Tool pattern by hand: bring up two validators as separate Compose projects from the bundle's validator compose and onboard both to the SV. Measure memory per validator unit.
3. Bring up a bare synchronizer unit and connect one of those validators to both synchronizers.
4. Where are the Admin API protos for a given Canton version published? Load them with `@grpc/proto-loader` and list party-to-participant mappings and vetted packages.
5. Is traffic enforced locally by default? Can base rate and price be set from config? Does `paid_traffic_cost` come back populated?
6. Which user right allows a participant-wide update stream?
7. Cold start time for the `minimal` preset on an Apple Silicon Mac.
8. What remains on the synchronizer after a validator unit is removed, and can the same name be re-added cleanly?

Also in M0: record fixtures, write `AGENTS.md`, set up CI for lint, typecheck, unit tests, and the dependency allowlist check.

Exit: findings written, sections 5, 7, and 8 confirmed or amended, contracts merged.

### M1. Network up, nodes in and out

`workbench up presets/minimal.json` reconciles a network into existence. The UI shows the network canvas with live status and supports add validator, stop, start, remove, logs, endpoints, and tokens. The CLI does the same.

Exit: from a clean machine with only Docker, bring up `minimal`, add two validators from the UI, remove one, and the spec file reflects each change. The same spec and lock file produce the same network twice.

### M2. Synchronizers, topology, packages, permissions

Synchronizer units with connect and disconnect from the canvas. Topology explorer per synchronizer and per node with a transaction timeline. Vetting matrix. Party list with hosting. User and rights management. DAR upload with per-node targeting.

Exit: a developer can answer "which participants host this party, with what permission, and have they vetted my package" without leaving the UI.

### M3. Ledger explorer and deploy

Update collectors for every validator. Projection views per party and per validator. Transaction tree. Privacy view. Active contracts browser. Command submission with generated forms. Daml script runner. Watch mode that rebuilds with `dpm` and re-uploads.

Exit: run a multi-party workflow from the UI and see how each party's and each validator's view of it differs.

### M4. Traffic

Per-transaction cost with per-member breakdown. Member balances over time. Pre-submit estimate next to actual. Scenario runner that executes a workflow N times and reports the distribution. Projection calculator under configurable price parameters.

Exit: a developer gets a credible monthly traffic estimate for their workflow mix, with the measurement method shown.

### M5. Packaging and upgrades

Signed and notarized macOS app. `stack-bump` tool and scheduled job. Conformance matrix across the supported stacks. User documentation.

Exit: a new Splice release becomes a supported stack through one reviewed PR opened by automation.

### Later

Fault injection (pause nodes, delay links), contract reassignment between synchronizers in the UI, external parties and interactive submission, snapshot and restore, add-on units (Keycloak, PQS, observability), read-only attach to a remote validator, hosted team mode.

## 12. Workstreams for agents

Each workstream owns directories. An agent edits only what it owns, plus tests. Changes to `packages/contracts` go through a separate contract PR that you or a lead agent review.

| ID | Workstream | Owns | Depends on | Done when |
| --- | --- | --- | --- | --- |
| A | Unit kinds | `units/*`, `stacks/`, `presets/` | contracts, M0 findings | Each kind renders, joins, leaves, and reports health. Snapshot tests on rendered output |
| B | Runtime driver | `packages/runtime` | contracts | Per-unit lifecycle, logs, ports, shared network, tested against a trivial compose project and a real unit |
| C | Adapters | `packages/canton-client` | contracts, fixtures | Every row in section 10 has an adapter function with a fixture test |
| D | Daemon and CLI | `apps/daemon`, `apps/cli`, `packages/store` | A, B | Reconciler converges for every preset and for add and remove. Module registry loads features |
| F | UI shell and kit | `apps/web`, `packages/ui` | contracts, fixture daemon | Shell, router, data layer, components, canvas primitive |
| G1 to G6 | Features: network, topology, permissions, ledger, deploy, traffic | `features/<name>` | C, D, F | Routes, collectors, and panel work against fixtures and a live network |
| H | Conformance and CI | `e2e/`, `.github/`, `fixtures/` tooling | B | Golden scenario passes on each supported stack. Fixture recorder works. Allowlist check enforced |
| I | Desktop | `apps/desktop` | D, F | Signed app starts the daemon and opens the UI |
| J | Upgrade automation | `tools/stack-bump` | A, C, H | Opens a PR with a new manifest and conformance results |

### Waves

- **Wave 0, serial**: M0.
- **Wave 1, four agents in parallel**: A, B, C, F. Plus H starting the CI harness. C and F work against recorded fixtures, so neither needs a running network.
- **Wave 2**: D integrates A and B. G1 (network) builds on D and F. This completes M1.
- **Wave 3, up to five agents in parallel**: G2 to G6. Each feature is one folder holding its routes, collectors, and panel, so they do not collide.
- **Wave 4**: I and J.

### Rules for every agent (goes into `AGENTS.md`)

1. Look up Canton and Splice behavior in the pinned protos, OpenAPI specs, and docs.canton.network. Do not rely on memory for API shapes.
2. Only `packages/canton-client` speaks upstream wire formats.
3. No new dependency without a dedicated PR and an allowlist entry. If a library is small or recent, write the module.
4. Units and features register through `UnitKind` and `FeatureModule`. No feature imports another feature. No unit kind imports another unit kind.
5. Every PR has tests that run without Docker. Tests that need a live network are tagged and run in the conformance job.
6. No upstream version strings outside `stacks/`.
7. No use of Splice `*-internal` APIs unless the adapter function is marked unstable and covered by the conformance suite.

## 13. Staying current with upstream

- **Tracking**: a scheduled job reads the Splice releases page and the docs version dashboard. On a new version it runs `stack-bump`.
- **stack-bump**: creates a manifest with bundle and OpenAPI checksums, diffs the bundle's validator and SV compose files and the OpenAPI entries for the endpoints we call against the previous stack, prints what changed, then runs the conformance suite.
- **Why upgrades stay cheap**: units use upstream compose files unmodified and add only a small overlay, so most upstream changes arrive with the bundle. Our overlay depends on upstream service names and ports, and the diff step is what catches a rename.
- **Conformance suite**: brings up `minimal`, adds and removes a validator, allocates parties, uploads a DAR, runs a two-party workflow, and asserts that every adapter function returns well-formed domain objects.
- **Support window**: the stacks currently on MainNet, TestNet, and DevNet.

## 14. Risks and open questions

| Risk | Mitigation |
| --- | --- |
| Memory. One unit per validator means a participant JVM, a validator app JVM, and a Postgres each | Measure in M0. Wallet and ANS UIs off by default. Memory estimate shown before adding a node. Stop idle units |
| The bundle's SV compose may not suit a standalone local network | M0 question 1, with upstream LocalNet's `sv` profile as fallback |
| Overlays depend on upstream service names and ports | `stack-bump` diff and conformance suite |
| Admin API protos are internal-facing and can change between Canton minors | Adapter seam, protos pinned per stack, conformance suite |
| Per-member traffic depends on log scraping | Single adapter function, labeled in the UI, replaced if an API appears |
| In-house UI kit and canvas cost more up front than off-the-shelf libraries | Scope the kit to what the six features need. Native elements first |
| DAR type information for generated forms needs a Daml-LF reader | Spike early in M3. Fallback is raw JSON input with template and choice pickers |
| Removed validators leave state on the synchronizer | M0 question 8. Show departed nodes in the topology view |

## 15. Decisions taken by default

Change any of these before M0 ends. After that they are expensive.

1. Build our own network layer on upstream compose files. Do not depend on the Builder Tool, canton-localnet, or canton-barebones.
2. One Compose project per node, for every node. No shared-JVM mode.
3. TypeScript everywhere, with the allowlist in section 8 as the complete set of dependencies.
4. NetSpec is JSON.
5. In-memory store rebuilt from the nodes. No database and no PQS dependency.
6. Ledger API through JSON, Admin API through gRPC.
7. Web UI served by the local daemon is the web deliverable for v1.
8. macOS desktop through Electron.
9. Supported stacks follow what MainNet, TestNet, and DevNet run.
