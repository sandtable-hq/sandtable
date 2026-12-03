# @sandtable/model

The shared types, schemas, and interfaces every part of Sandtable codes against: the daemon, the CLI, the web app, unit kinds, layouts, adapters, and features. It imports nothing from the repository and runs in Node and in browsers. Its only dependency is zod.

It is the M1 and M2 surface, reviewed and then frozen. A change to it is proposed on its own and reviewed before anything builds on it (AGENTS.md).

## What is in it

| File | Holds |
| --- | --- |
| `names.ts` | Naming rules: network names, unit ids, party aliases, user ids, party hints, port blocks |
| `spec.ts` | `NetworkSpec`, the network as Sandtable runs it: units and seed, what the files resolve to (spec-v2.ts). Its schema, types, `parseSpec`, and the rules that span fields. Seed DARs named by URL with their sha256, and where each DAR is read from: `darKeyOf`, `darFileOf`, `downloadsOf`. Its `apiVersion` stays `sandtable/v1`, but no file is read in this shape: the store refuses one |
| `spec-v2.ts` | PLAN.md v6, phase A6: the network spec `sandtable.json` at `sandtable/v2` and the app spec `sandtable.app.json` at `sandtable-app/v1`. `parseNetworkFile`, `parseAppFile`, and `resolveNetwork`, which checks every file's rules and the rules across files (one synchronizer, unique names, each file seeding only on its own validators) and merges them into a `NetworkSpec` plus the apps, each an `AppDef`: each app's nodes in list order, then the network spec's own. `appOfUnit`, `appOfParty`, `appOfUser`. `networkFileOf` writes a v1 spec as v2. An app spec lists its workflow specs in `workflows`, and the resolved network names them by path from `sandtable.json` (`ResolvedNetwork.workflows`). Problems name their file |
| `workflow.ts` | Milestone W: the workflow spec at `sandtable-workflow/v1`, one workflow's roles, steps, legs, outcomes, run keys, and the conditions (`where`) that tell apart steps taking the same action. `parseWorkflowFile` checks a file's shape and its own rules (references between roles, steps, and legs; one action per step; a flow that starts, reaches every step, and can always end in an outcome); `resolveWorkflows` checks the rules across files against the resolved network (one id per workflow in an app, disclosed contracts served by apps of the network, pinned parties it seeds) and gives each a `WorkflowDef`. The names of templates, interfaces, and choices are checked against the DARs by the Workflows feature |
| `revision.ts` | Canonical JSON and content hashes. A spec revision names exactly one spec |
| `schema.ts` | JSON Schemas for editors, committed under `schema/`: the network spec, `sandtable-network-v2.json`, the app spec, `sandtable-app-v1.json`, and the workflow spec, `sandtable-workflow-v1.json`. The spec's v1 shape, `NetworkSpec`, is what the files resolve to inside Sandtable; no file is read in it |
| `lock.ts` | `sandtable.lock.json`: stack checksum, image digests, port blocks, and DAR checksums. A lock written under v5 may still hold its app gateways' ports under `apps`: they are read, and dropped when the lock is written next |
| `stack.ts` | `stacks/<id>.json` and `stacks/<id>.qualification.json`. A manifest may pin the Admin API's `.proto` files inside one of the stack's images (`protos`) |
| `state.ts` | `.sandtable/<network>/state.json` and the journal |
| `status.ts` | Vocabularies: unit kinds, layouts, run intents, observed statuses, activities, step classes, plan states |
| `network.ts` | What `/api/network` reports: hosts, units, links, departed units, the apps the spec is composed of (each `AppDef` as resolved), memory, log lines. `NetworkSnapshotSchema` checks a snapshot at run time |
| `env.ts` | The connection contract, `Env` version 1, as `/api/env` serves it and `.sandtable/<network>/env.json` holds it: per unit its kind, endpoints, parties by alias, seeded users, and admin token, and per app its validators, parties by alias, and users (`envAppsOf`, `envOfApps` for one app's part). `PublicEnv` is the same without secrets. `EnvSchema` and `PublicEnvSchema` check it at run time. `TokenRequest` and `LedgerToken` for `POST /api/tokens` |
| `env-format.ts` | The contract as `SANDTABLE_*` variables, an app's parties as `SANDTABLE_APP_<APP>_PARTY_<ALIAS>`: `formatDotenv`, `formatShell`, `formatEnv`, and `EnvNameClash` when two values would share a name |
| `env-template.ts` | Templates: `{{ network }}`, `{{ audience }}`, `{{ units.<unit>.endpoints.<name> }}`, `{{ units.<unit>.parties.<alias> }}`, `{{ apps.<app>.parties.<alias> }}`, `{{ token <unit> <user> }}`. `templateTokens` lists the tokens a template asks for, `renderTemplate` fills it, and `TemplateError` gives every problem with its line |
| `plan.ts` | Plans, steps, approvals, and the changes the UI and CLI make. `PlanSchema` checks a plan at run time |
| `ledger.ts` | Parties, users, rights, packages, vetting, update headers, events, collector states, privacy cells, commands |
| `nodes.ts` | What Sandtable needs from the nodes: `LedgerApi`, `ValidatorAppApi`, `SvAppApi`, `ScanApi`, `NodeError`, and from M3 the Admin API: `AdminApi`, `ParticipantAdminApi`, `TopologyReadApi` |
| `admin.ts` | What the Admin API reads, in our own types: topology stores, mapping kinds, `TopologyTransaction`, `SynchronizerConnection`, `AdminNodeStatus`, `TrafficState` |
| `daml-types.ts` | What a DAR declares, read by `packages/dar`: `DarContents`, packages, modules, templates, choices, interfaces, data types, and `DamlType`, the serializable types command forms are generated from |
| `runtime.ts` | What Sandtable needs from Docker: `RuntimeDriver`, `ComposeProject` |
| `units.ts` | `UnitKind` (with its optional `connectivity` steps for going offline and online), `Contribution`, `Layout`, `RenderedLayout`, `StepDef`, `StepContext` |
| `api.ts` | Core routes, `route`, path filling, the token header, the event stream, error codes |
| `modules.ts` | `ServerModule`, `handler`, the services a feature receives, collectors and other long-lived services (`ServiceDef`), CLI commands |
| `web.ts` | `WebModule<Screen>` and the services a screen receives, among them `useAppFilter` |
| `apps.ts` | The app filter (phase A8): `?app=` in the address (`appsInSearch`, `searchWithApps`, `keepApps`), and `appFilterOf`, which says what belongs to an app (its validators, the parties its spec declares or its validators host, its users, its DARs) and which apps a transaction is between |

Who implements what:

| Interface | Implemented by |
| --- | --- |
| `UnitKind` | `units/sv`, `units/validator` |
| `Layout` | `layouts/shared` |
| `RuntimeDriver` | `packages/runtime` |
| `NodeAccess` and the APIs in `nodes.ts` | `packages/canton-client` |
| `NetworkService`, `CollectorService`, `EventPublisher` | `packages/services`, through the daemon |
| `ServerModule`, `CliCommand` | each `features/<name>/server` and `shared` |
| `WebModule`, `WebContext` | each `features/<name>/web`, and `apps/web` |

## Running

```
npm test                                  every test in the repository, these included
npm run schema -w @sandtable/model regenerates the JSON Schemas under schema/ after spec.ts, spec-v2.ts, or workflow.ts changes
```

A test fails when a committed JSON Schema is out of date.

## Decisions

**The spec holds what exists. State holds everything else.** Run intent, port blocks, onboarding secrets, resolved party ids, and the configuration that last became ready are in state (PLAN.md decision 11). The spike kept parked validators in its description file. The model does not: parking is a run intent, `stopped`, set with a `set-intent` change.

**Offline is a run intent, and an offline unit reads as `stopped`.** Taking a validator offline (PLAN.md section 6.7) disconnects its participant from its synchronizers through the Admin API while its hosts keep running. It is held in state as a third run intent, `offline`, next to `running` and `stopped`, and set with the same `set-intent` change. So it survives daemon and Docker restarts, and when the hosts restart, which connects the participant again, the engine disconnects it again. There is no `offline` observed status: a unit whose intent is offline is `stopped` once its participant's Admin API lists no connected synchronizer, with a `statusDetail` that says it is offline; `running` or `degraded`, with a detail that says it should be offline, when it is connected again; and `unknown` when the list cannot be read. A new status would have to be learned by every view of statuses, while `stopped` already reads right for a unit that takes no part in the network, and `UnitSnapshot.intent` tells offline and parked apart.

**The spec accepts only what is built.** Kinds `sv` and `validator`, the `shared` layout, and a seed of parties, users, and DARs. The vocabularies already name `synchronizer` and `isolated`, so views are written once, but a spec using them is rejected until M4 and the isolated layout extend the schema.

**Units and hosts have separate status lists from one vocabulary.** In the shared layout a unit cannot be interrupted or stray on its own: those describe the shared processes. A host is never orphaned or departed. `departed` is new: a removed validator stays visible on the synchronizer (spike, F16).

**One `route` declaration serves the client, the server, and the CLI.** The web shell's typed client, `handler` on the server, and `CliCommand` all take the same `RouteDef`.

**A change runs in three phases.** Every unit's `prepare` steps, then the layout's `apply` steps once, then every unit's `settle` steps. Joining a validator prepares by issuing its onboarding secret and settles by recording its identity. The layout's steps write the configuration, create databases, check the merged configuration, restart the hosts, and wait for them. A rollback runs the same `apply` steps with the last configuration that became ready. Deleting a removed unit's data is the layout's `release`, because only the layout knows where the data is.

**A unit kind says how it goes offline.** `UnitKind.connectivity(direction, unit)` returns the steps that take a unit offline or bring it back online without a restart, outside the layout's `apply` steps. It is optional: a kind without it cannot be offline, which is how the sv unit refuses, and the test fakes of other workstreams need no change. The offline steps probe the node first, so the engine runs them again after any restart of the hosts, and they cost nothing when the unit is still disconnected.

**Handlers fail with an API error code.** A handler throws `RouteError` with a code from `API_ERROR_CODES`; the daemon answers with that code's status from `API_ERROR_STATUS`. Any other error is `internal`.

**Driver calls take a signal and a timeout.** Every `RuntimeDriver` method accepts `CallOptions`, so a step's cancel signal and deadline reach Docker.

**Endpoints have fixed names.** `ENDPOINT_NAMES` in `network.ts`: a unit kind names its port bindings with them, and node access looks a unit's APIs up by them.

**Node access goes through interfaces with an explicit actor.** `nodes.ledger(unit, { userId })` returns a `LedgerApi`. Its methods are the read and write paths the spike proved (F19), in our own types. A failure is a `NodeError` with a reason, so a reader reports `unreachable` or `unauthorized` as unknown, never as absent.

**Ledger API calls take a signal and a timeout.** Every `LedgerApi` method accepts `LedgerCallOptions` last, the same shape as the driver's `CallOptions`, so a caller cancels a request instead of abandoning its promise. Running out of time is a `NodeError` "unreachable" with code `TIMEOUT`; a cancelled call rejects with the signal's reason. `deleteUser` deletes a user and its rights (`DELETE /v2/users/{user-id}`).

**The connection contract is versioned, and its secrets are apart.** `Env` carries `version: 1`. A field added within a version is dropped by older clients' schemas, not refused; a field that changes meaning or goes away is a new version. `PublicEnv` is the contract without secrets, and `publicEnv(env)` makes one, so `GET /api/env/public` can hand out the public part alone, to an agent with read access; `Env` adds each unit's admin token. The dotenv, shell, and template formatters take either, and write a token only when the env has one. They are pure and live here so the CLI and the web UI write the same files. A token for any other user comes from `POST /api/tokens`, whose access is `change`: it hands out that user's rights.

**Snapshots and plans have run-time schemas.** `NetworkSnapshotSchema` and `PlanSchema` parse to exactly the `NetworkSnapshot` and `Plan` interfaces; a test fails to type-check when the two drift apart. The interfaces stay the readable reference. Clients, the web shell first, check what they receive with them, and the testkit's builders produce only what they accept.

**Collectors report into the daemon, and features follow the network.** `CollectorDef.start(ctx, signal, report)` returns once the collector runs; it keeps working until the signal aborts. It reports its statuses, and the index its headers come from, through `report`, and every feature reads every collector through `ServerContext.collectors`. `NetworkService.subscribe` delivers the current snapshot and then each one that differs, so a collector never polls the network itself.

**Features read tokens through the network service.** `NetworkService.token` is the same as `POST /api/tokens`, so a feature, such as the wallet, uses a token for a user without a route of its own.

**A feature may run a long-lived service.** `ServerModule.services` holds `ServiceDef`s: the daemon starts each once it listens, aborts its signal when it stops, and waits for the promise a service returns to settle, so its listeners are closed once the daemon has stopped. The wallet's endpoint is one. Collectors stay as they are: a service reports no collector status.

## The web shell's questions

The UI session built against a provisional file and listed seven gaps in the plan. The answers:

1. **Status during a shared restart.** A separate field, `UnitSnapshot.activity`, set to `restarting` while a plan restarts the shared processes. The unit's status stays what it was.
2. **API details.** Events at `/api/events`, core topics `network` and `plan` with full snapshots, feature topics `<feature>/<name>`, error body `{ error: { code, message, details? } }` with the codes in `API_ERROR_CODES`, and the token in `Authorization: Bearer <token>`.
3. **Where hooks live.** On the screen context, `WebContext`, defined here, so features use `useQuery` without importing `apps/web`.
4. **Token storage.** Session storage for the tab, never local storage. The token arrives in the URL fragment, never in a query string.
5. **The `Screen` type.** `WebModule<Screen>` is generic. The web shell sets `Screen` to its React component type, so the model has no React dependency.
6. **The dev server and the daemon's origin check.** The daemon allows one extra origin, given with `--dev-origin`.
7. **Statuses that do not fit the shared layout.** `UNIT_STATUSES` and `HOST_STATUSES` say which apply where.

The web shell now builds on this package. It also asked for `CORE_QUERY_KEYS`, `TOKEN_FRAGMENT_PARAM`, and `API_ERROR_STATUS`, which are here.

## Not in it yet

These arrive with the milestone that needs them, as reviewed changes: synchronizer units and links between synchronizers (M4), the isolated layout, seed scripts (M3), and traffic samples and balances (M5). The Admin API and topology transactions (M3) are in `admin.ts` and at the end of `nodes.ts`.

**`NodeAccess.admin` is optional for now.** Every implementation of `NodeAccess` would otherwise have to add it in the same change, and most of them are small fakes in other workstreams' tests. `packages/canton-client` implements it. A caller that finds it missing reports what it would have read as unknown. Making it required is a later change that also gives these fakes an `admin`: `features/ledger/server/testing.ts`, `features/deploy/server/testing.ts`, `features/topology/server/topology.test.ts`, `layouts/shared/src/fakes.ts`, `units/sv/src/sv.test.ts`, `units/validator/src/validator.test.ts`, `packages/services/test/fakes.ts`, `packages/testkit/src/scenarios.ts` (`wrapLedger`), `e2e/shared-layout/render.qual.ts`, and the testkit's `FakeNodeAccess`, which tests can already pair with the testkit's `FakeAdmin` through `withAdmin`.

**Admin API calls carry no actor.** The Admin API has no auth in any layout (PLAN.md section 6.6), so `admin(unit)` takes none, like `validatorApp(unit)`. If upstream's Admin API auth is ever switched on, the actor is added then.

**DARs named by URL are read from a checked copy in the project's folder.** A spec names a DAR it does not hold by `{ "url", "sha256" }` (phase A4). The spec stays what the author wrote: no field is filled in when it is parsed, so a parsed spec parses again to itself, as plans read back after a restart need. Where the file is follows from its sha256 alone, `.sandtable/_downloads/<sha256>.dar` (`downloadedPath`), so every reader finds it with `darFileOf` and nothing records it. A DAR is known by its path or its URL (`darKeyOf`): seed keys and the lock's `dars` use it, so a spec without URLs keys everything as before. `packages/home` downloads and checks the files, for `sandtable start` and `sandtable check`; the seed checks a DAR against the sha256 its entry gives, by path or by URL. Fields with more than one form are zod unions without a discriminator; `parseSpec` reports the problems of the form an entry comes closest to.
