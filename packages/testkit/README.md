# @sandtable/testkit

Fakes, fixture builders, a fixture daemon, collector scenarios, and the fixture recorder. Every other workstream's tests use it, so tests run without Docker or a network. It is imported only by tests and qualification suites (`*.test.ts`, `*.qual.ts`, `e2e/`), which `tools/checks` enforces.

Everything is deterministic when you pass a `FakeClock`: ids, times, and call logs are the same on every run.

## What is in it

| File | Holds |
| --- | --- |
| `clock.ts` | `FakeClock`, `IdSequence`, `fakeHex`, `fakeFingerprint` |
| `builders.ts` | Valid model objects with defaults: spec, state, journal, network snapshot, env, plans, lock, stack manifest, qualification, ledger updates, Compose projects, contributions. No Node imports |
| `fake-runtime.ts` | `FakeRuntimeDriver` implementing `RuntimeDriver`, and `FakePostgres` |
| `fake-nodes.ts` | `FakeNodeAccess` implementing `NodeAccess`: participants, parties, users, packages, ledgers, the SV app, Scan, validator apps |
| `fake-admin.ts` | `FakeAdmin`, an in-memory Admin API (`AdminApi`): topology stores per node, registered synchronizers, traffic. `withAdmin` puts it next to another node access |
| `link.ts` | `linkFakes`: nodes answer while the fake driver's shared hosts run |
| `scenarios.ts` | The collector scenarios of PLAN.md section 8.6 |
| `fixture-daemon.ts` | `startFixtureDaemon`: the core control API over `node:http` |
| `fixture-daemon-main.ts` | Runs the fixture daemon for the web app |
| `default-fixture.ts` | What the fixture daemon serves when given nothing |
| `control-client.ts` | `createControlClient` and `EventLog`: a typed client for the control API and its event stream |
| `sse.ts` | Writes and parses Server-Sent Events |
| `recorder.ts` | `FixtureRecorder`, `loadRecordings`, `replayFetch` |
| `qualification.ts` | Reads and writes `stacks/<id>.qualification.json` records |

## Builders

```ts
import { buildSpec, buildState, buildNetworkSnapshot, planForChanges } from "@sandtable/testkit";

const spec = buildSpec({ validators: ["bank-a", "issuer"] });             // sv "global" plus these
const state = buildState(spec, { intents: { issuer: "stopped" } });       // blocks in spec order
const network = buildNetworkSnapshot({ spec, state });                    // what /api/network would say
const plan = planForChanges([{ op: "add-validator", id: "bank-c" }], { running: ["global", "bank-a"] });
```

A builder whose type has a schema in `packages/model` validates its result and throws with every problem, so a fixture is never something the daemon would reject. `buildSpec` defaults to the sv `global` and validators `bank-a` and `bank-b`, on the stack id `test-stack`. Real stack ids and versions live only in `stacks/`.

`planForChanges` makes the plan the shared layout makes (PLAN.md section 6.2): an onboarding secret per added validator, render and validate, databases, one restart for the whole plan, wait or roll back, record identities, and drop the databases of removed units. The restart step is disruptive and the drops are destructive, and both wait for approval. Taking a validator offline, and bringing one named in `offline` back online, add safe steps after any restart and restart nothing, so such a plan runs at once (PLAN.md section 6.7); the fixture daemon then shows the validator `stopped` with an `offline: ...` detail and its link disconnected. Identities (`participantIdOf`, `operatorPartyOf`, `instanceIdOf`) are derived the same way everywhere, so a snapshot, a state, and a fake node agree.

## FakeRuntimeDriver

It cannot read Compose files. Tell it the services of a project, either directly or through the merged config:

```ts
const driver = new FakeRuntimeDriver({ clock });
driver.defineServices("st-demo", [
  { name: "postgres", containerName: "st-demo-postgres", config: { image: "postgres" } },
  { name: "canton", containerName: "st-demo-canton", stopExitCode: 143 },
]);
// or: driver.setMergedConfig("st-demo", (project) => ({ services: { ... }, volumes: { ... } }));
const postgres = driver.usePostgres("st-demo");   // psql through exec keeps a set of databases
```

`up` creates missing containers, starts stopped ones, and recreates a container when what Compose would compare has changed: the service's `config` if given, otherwise the project's files, env files, and variables. It honors profiles and the `services` option. `stop` leaves each service's `stopExitCode`, `down` removes containers and, with `volumes: true`, the project's volumes and the fake Postgres's databases.

Every method also takes the integration branch's optional `CallOptions { signal?, timeoutMs? }`, as a last argument or merged into the options of `up`, `down`, and `logs`: an aborted signal fails the call, and a held `up` gives up when either fires. `preflight` leaves the memory of `excludeProjects` out of what is in use.

`listProjects(prefix)` is the model's discovery by label: each project whose name starts with the prefix, with its containers and the labels of their services from the merged configuration, and its volumes (`discover(project)` answers for one project). The fake keeps no networks.

Every call is in `calls` (and `callLog()`), every container change in `effects` (and `effectLog()`), in order. Faults: `failNextUp` (with `leaveTemporary`, Compose dies mid-recreate and leaves `<id>_<name>` behind, which the next `up` replaces, as in spike F15), `holdNextUp` (an `up` that waits, for cancel and deadline tests), `exitContainer`, `failNextExec`, `onExec` handlers, `setBusyPorts`, `setAvailableMiB`, `setComposeVersion`, `addPreflightProblem`. `onUp`, `onDown`, and `onEffect` let a test react to what the driver does; `linkFakes` uses them to connect the driver to `FakeNodeAccess`.

## FakeNodeAccess

A world of participants, one per unit, on synchronizers the sv unit runs. Build it directly:

```ts
const nodes = new FakeNodeAccess({ clock });          // sv "global", its participant hosts the DSO party
const { operatorParty } = nodes.addValidator("bank-a"); // participant, secret, onboarding
const alice = nodes.allocate("bank-a", "alice");
nodes.createUser("bank-a", "st-reader", [{ kind: "readAsAnyParty" }]);
nodes.submitAs("bank-a", { actAs: [alice], commands: [{ kind: "create", templateId: "pkg:Main:Iou", arguments: { owner: alice } }] });
```

It keeps what the spike observed (F14 to F19) and the model documents:

- Offsets are per participant. Update ids and record times are shared by every participant that sees an update. A transaction reaches the participants hosting one of its stakeholders, each with only its own parties' events and witnesses.
- `updateById` returns null when the participant has no such update or the filter hides it. `recordTimeToOffset` returns `not-observed-yet` past what the participant observed, the offset of its last update at or before the time otherwise, offset 1 before its first update, and `not-found` for pruned times or a synchronizer it is not on.
- `updatesPage` returns at most `maxPageSize` updates after `afterOffset`. `highestOffset` is the offset of the last one when the page is full, and the ledger end otherwise, so a reader continues from it and an empty filtered page still moves it forward.
- `ready()` answers false while a node is starting and throws `unreachable` when it is down. Every other call on a node that is starting or down throws `unreachable`.
- `createUser` on an existing user returns `created: false`. Allocation needs a synchronizer when the participant has several, and records a topology update.
- The SV issues secrets. A validator onboards once per participant: one license and one operator party even when resumed with the same secret. A secret never issued, or used by another participant, leaves the validator app not ready. `removeParticipant` keeps the license, the parties, and the vetting, and adding the unit again gives a new participant id.
- Rights are enforced: every call needs an existing user (`UNAUTHENTICATED`), admin calls need `participantAdmin`, reads need read rights for the filter, submissions need act-as (`PERMISSION_DENIED`). `ledger-api-user` is an admin on every participant. `enforceRights: false` turns this off.
- Failures are `NodeError`s with the model's reasons. Codes are Canton's error codes from the error code reference on docs.canton.network where one applies, such as `PARTICIPANT_PRUNED_DATA_ACCESSED` and `CONTRACT_NOT_FOUND`.

What it does not model: Daml. A created contract's signatories are the act-as parties and its observers are the known parties named anywhere in its arguments. Exercises are consuming unless the choice is in `nonConsumingChoices`.

Every Ledger API call takes the model's `LedgerCallOptions` last: an aborted signal rejects with its reason before anything is recorded. `hangNext({ api?, unit?, method?, times? })` makes the next matching calls not answer, as a node that stopped answering: a held call rejects with its signal's reason when the signal aborts, and with `unreachable`, code `TIMEOUT`, when its `timeoutMs` passes. `hungCalls` counts the calls held now, and `releaseHung()` lets them answer, late. `deleteUser` needs an admin, answers `USER_NOT_FOUND` for an unknown user, and the deleted user's token is refused afterwards.

Controls: `setParticipantStatus`, `setValidatorAppStatus`, `setSvStatus`, `setScanStatus`, `setAllStatus` (`up`, `starting`, `down`), `connect`, `disconnect`, `addSynchronizer`, `lag` and `catchUp`, `tick`, `prune`, `registerDar`, `appendUpdate` (for reassignments and other updates the fake does not make by itself), and `failNext` for scripted `NodeError`s. Inspect with `calls`, `callLog()`, `licenses()`, `issuedSecrets()`, `partiesOn`, `ledgerEndOf`.

The sv unit has its own validator app, onboarded with the network, whose operator party is `sv::…`.

`linkFakes(driver, nodes, { project, canton, splice, onSpliceStarted })` connects the two fakes for an engine test: participants answer while the Canton host's container runs, and validator apps, the SV app, and Scan while the Splice host's does. A stop, crash, or removal takes them away. `onSpliceStarted` is where the test plays the layout's part, such as `nodes.startValidator(unit, secret)` for the secrets the hosts were started with.

`latestPrunedOffset()` answers 0 when nothing is pruned. A party filter with no parties throws a `TypeError`, as the real client does.

## FakeAdmin

An in-memory Admin API for M3 (`AdminApi` in `packages/model/src/nodes.ts`). Each unit has a participant node and, when added, a sequencer and a mediator node, each with its authorized store and the synchronizer stores transactions are recorded in.

```ts
const admin = new FakeAdmin({ clock });
const bank = admin.addNode("bank-a", "participant");       // returns its uid
admin.addNode("global", "participant");
admin.addNode("global", "sequencer");
const store = { kind: "synchronizer", synchronizerId: "global-domain::1220aa", physical: false } as const;
const certificate = admin.transaction({ store, content: { kind: "synchronizer-trust-certificate", participant: bank, synchronizerId: store.synchronizerId, featureFlags: [] } });
admin.publish(certificate, [{ unit: "global", node: "sequencer" }, { unit: "bank-a", node: "participant" }]);
admin.register("bank-a", { alias: "global", synchronizerId: store.synchronizerId });
const nodes = withAdmin(new FakeNodeAccess(), admin);       // nodes.admin("bank-a") is admin.api("bank-a")
```

Recording a transaction on some nodes and not others is how a test shows propagation. A later serial of the same key ends the earlier row, as a node's store does, and `transactions` keeps only rows still in effect unless asked for `"history"`. Filters match the field the Admin API filters each kind by, by prefix, which is a guess the qualification scenario checks. `disconnect` and `reconnect` change a registered synchronizer by alias, and `setSynchronizerReachable(id, false)` makes `reconnect` answer false. `restartParticipant(unit)` connects a participant to every active registration that is not manual-connect, as a restart of its host does, which is how a test checks that a validator taken offline is disconnected again after the shared processes restart. `reconnectsBySelf(unit)` undoes every disconnect of that unit at once, standing in for a validator app that connects its participant again by itself, the open question of spike E13. `setNodeStatus(unit, node, "down")` makes that node unreachable, a unit without a node fails with code `NO_ENDPOINT` as the client does, and `failNext` scripts any other NodeError. For traffic, `addTrafficSummary(unit, summary)` and `setMemberTraffic(unit, member)` give the sv unit's sequencer what it answers, and `addVerdict(unit, verdict)` its mediator; the sequencer refuses a whole request for a time it has no summary for, as Canton's own test shows a node does, and the numbers are the test's, such as spike F27's. Error codes the fake makes up start with `FAKE_`. Every call is in `calls` and `callLog()`, named like `transactions party-to-participant synchronizer:<id>`; a fault's `method` matches a call's name or any name it starts, so `transactions party-to-participant` fails that kind in every store.

## Collector scenarios

`collectorScenario(name)` returns a world, the `NodeAccess` a collector receives with the scenario's fault around one unit's Ledger API, the reader user, and what a correct collector ends with: its state, the offsets and update ids it holds once each, and where its coverage starts. Names: `clean-run`, `reconnect-mid-page`, `duplicate-delivery`, `unit-stopped`, `unauthorized`, `pruned-offset`, `lagging-validator`, `reassignment-events`, `topology-events`. `scenarios.test.ts` runs a minimal collector through each to show the expectations can be met.

## Fixture daemon

```ts
const daemon = await startFixtureDaemon({ port: 0, token: "t", fixtures: { network, plans } });
const client = createControlClient({ baseUrl: daemon.url, token: "t" });
const log = await EventLog.open(client);
await client.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes: [{ op: "add-validator", id: "bank-c" }] } });
```

It serves every route in `coreRoutes` and the event stream at `/api/events`, with the `network` and `plan` topics carrying full snapshots; a new stream first gets the current network and every plan. It checks the token in `Authorization: Bearer`, the Host header, and the Origin header when present (`allowedOrigins` adds the web dev server's). Errors are `{ error: { code, message, details? } }` with these statuses: unauthorized 401, forbidden-origin 403, not-found 404, invalid-request 400, stale-revision 409, busy 409, invalid-spec 422, node-unreachable 502, internal 500.

Behavior worth knowing when testing against it:

- A change request is validated (body, base revision, and the spec rules a change can break) and becomes a plan from `planForChanges`. The new revision cancels plans still awaiting approval. Added units appear as `absent`, removed ones as `orphaned`.
- An approval names the revision and steps that await approval. Naming some of them approves those and the plan keeps waiting. When none are left, it runs, one step every `stepMs` (the restart takes three). Approving while another plan runs answers `busy`.
- Running a plan plays it on the network: added units are `creating`, the restart sets the shared hosts to `creating` and the units in them to activity `restarting`, added units are `joining`, then `running` with a participant id. Parked units leave the hosts, resumed ones return with the same participant id, removed ones move to `departed` and never stay in `units`.
- `failSteps` or `failNextStep` fails a step: the plan fails and the network is rolled back.
- Cancelling stops a plan after its running step.
- `routes` adds routes, such as a feature's, and `publish` sends events on any topic. A handler that throws an error with an API error `code` and a `message` (the model's `RouteError`, or `FixtureApiError`) is answered with that code, its status, and its `details`.

For the web app:

```
node packages/testkit/src/fixture-daemon-main.ts [--port 4600] [--step-ms 1500] [--dev-origin <origin>] [--fixture <file.json>]
SANDTABLE_DAEMON_URL=http://127.0.0.1:4600 npm run dev -w apps/web
```

It prints `http://127.0.0.1:<port>/#token=<token>`. Open the web app with the same `#token=` fragment. `--dev-origin` defaults to Vite's `http://127.0.0.1:5173`.

## Recorder

```ts
const recorder = new FixtureRecorder({ fetch });
const client = makeLedgerClient({ fetch: recorder.fetchFor("ledger-api") }); // whatever the adapter takes
recorder.name("updates-page-first");                                         // optional, for the next request
await client.updatesPage(...);
await recorder.save(fixturesDir("<stack-id>"));                                // fixtures/<stack-id>/<api>/<name>.json
const fetchForTests = replayFetch(await loadRecordings(fixturesDir("<stack-id>"), "ledger-api"));
```

Requests pass through unchanged. A recording keeps the method, the path and query without the host, the request body, the status, the content type, and the response body. Headers are not kept. Values under keys naming a token, secret, password, key, credential, or cookie, and strings shaped like a JWT, become `<redacted>`. `save` refuses a recording that still looks like it holds a credential. `replayFetch` answers by method and path, and by request body when several recordings match.

## Proposed model changes

These are worked around here and listed for review:

1. `QualificationSchema.results` should be a partial record. zod 4 makes a record keyed by an enum exhaustive, so a file must hold all seven capabilities. `qualification.ts` checks entries one by one with the model's entry schema meanwhile.
2. `LedgerApi` needs the latest pruned offset (`/v2/state/latest-pruned-offsets`, PLAN.md section 8.2, step 1). The fake has `latestPrunedOffset()`, the name the integration branch uses.
3. The HTTP status of each `ApiErrorCode` (`API_ERROR_STATUS` here) belongs next to the codes.
4. `LedgerApi.updatesPage` should say what `highestOffset` means, and `ready()` methods whether an unreachable node returns false or throws. The fake's choices are above.
