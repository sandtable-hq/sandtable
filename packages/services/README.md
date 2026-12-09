# @sandtable/services

The operation engine and the services features share (PLAN.md sections 7 and 9). Workstream D owns the core; feature verticals add their own files.

Everything concrete is injected through a `NetworkContext`: the layout, the unit kinds, the runtime driver, node access, token minting, the stack manifest, a clock, and an id source. Nothing here names Docker, Compose, or a Canton API.

| File | Holds |
| --- | --- |
| `network.ts` | `NetworkController`: the model's `NetworkService` (the spec, state, the lock as on disk, env, changes, and following the network) plus plans, approvals, cancel, logs, tokens for a user on a unit, publishing status as events and to subscribers, keeping `env.json` and the `env` topic current, and the endpoint lookups node access uses |
| `planner.ts` | `makePlan`: compares the spec and the requested run intents with state, and decides what changes |
| `program.ts` | `buildProgram`: the steps of a plan, from its spec and decisions |
| `engine.ts` | `OperationEngine`: runs one plan at a time, journals every event, saves state after each step, rolls back, resumes |
| `snapshot.ts` | `deriveSnapshot`: observed status per section 7.3 |
| `driver.ts` | `boundDriver`: a runtime driver whose calls carry one step's signal and deadline |
| `changes.ts` | `applyChanges`: the UI's and CLI's changes, written into the spec's JSON as the developer wrote it |
| `render.ts` | Contributions and rendering, shared by the planner, the engine, and status |
| `plan-record.ts` | What `plans.json` keeps about each plan |
| `events.ts` | `EventBus`, and a publisher scoped to one feature's topics |
| `collectors.ts` | `CollectorRegistry`: the model's `CollectorService`, holding what each collector last reported through its `CollectorReport` |
| `logs.ts` | Log lines from shared hosts, attributed to units |
| `seed.ts` | What planning compares to decide whether a unit needs seeding, and the DAR paths steps see |
| `dar.ts` | A DAR's main package id from its manifest, for the lock |
| `lock.ts` | Writing the lock: port blocks, and the seed DARs' checksums |

## A plan

`makePlan` decides, and `buildProgram` turns the decisions into steps. The steps, in order:

1. `<unit>:intent`: record a run intent. Its class is the class of the restart it causes, so it is approved with it.
2. `<unit>:condemn`: for each unit to remove (left the spec, or condemned by a failed change). Destructive. Journaled before anything is deleted.
3. For each round: `<unit>:create` for new instances (instance id and port block), each joining or leaving unit's `prepare` steps, `apply/preflight`, the layout's `apply()` steps as `apply/<step>`, the layout's `release` steps for units that left the running configuration in this round, then the units' `settle` steps.
4. Connectivity (PLAN.md section 6.7), from the unit kind's `connectivity` steps: each unit coming online is connected again (`<unit>:reconnect` for a validator) and only then has its `<unit>:intent` recorded as running; then each unit that is to be offline is disconnected (`<unit>:disconnect`). All safe, and run again after a crash rather than left uncertain, since connecting or disconnecting twice is harmless.
5. Seed (PLAN.md section 7.6): each seeded unit's `seed` steps by position, so every unit's parties come before any unit's users, and users before DARs. All safe.
6. Removed units that were not running: their `release` steps, then their leave steps.
7. `<unit>:forget` for each removal, which moves it to `departed` if its leave steps did not already.
8. `network/stop` when the sv unit's intent is stopped.
9. `network/destroy` in a destroy plan (`makeDestroyPlan`, the only step it has): destructive, it runs `down` with the volumes on the network's own Compose projects once `destroyProblems` finds none. That asks for positive proof: no container of another network, none without a Sandtable label, and no volume or Docker network without a container to vouch for it unless `destroying.json` in the network's folder records that this destroy proved them before it started deleting. It is done when discovery finds nothing left of them. When the plan is done, the engine removes `state.json` and forgets the network.

A unit kind's step keeps its id when it already starts with `<unit>:`, as `units/sv` and `units/validator` name theirs. Releasing comes before a leaving validator's settle steps, because its settle step forgets the instance, and its databases are dropped only once the hosts run without it.

A unit is seeded when it will run and one of its seed entries is not recorded as done in its current version (`seed.ts`): the planner compares the keys and fingerprints the unit kind records, `party:<alias>` and `user:<id>` with the model's `revisionOf` of the entry, and `dar:<path>` with the DAR's sha256. A unit joining in the plan is seeded after it joins. DAR keys hold the path as the spec writes it, relative to the spec's folder, and steps read the file through `StepContext.specDir`, the spec's folder. A DAR that cannot be read refuses the plan.

The lock records each seed DAR's sha256 and main package id, read from the DAR's manifest (`dar.ts`), when a plan is made. With `frozen`, a DAR the lock does not name or whose bytes differ refuses the plan and the lock is left alone.

Pre-flight runs before every round's apply steps. It leaves the network's own Compose projects out of the memory in use (`excludeProjects`), since the change replaces them, and checks only ports the running hosts do not already hold.

A first start, or validators added while the SV is not running, takes two rounds (`apply-1/...`, `apply-2/...`): validators need onboarding secrets from a running SV.

A unit whose intent is offline stays in the running configuration, and its kind's offline steps run after any rounds. The planner puts them in a plan when the change takes the unit offline, when it asks for offline again for a unit that is offline already (for a participant that something connected again), and whenever the plan has a round, because starting or restarting the hosts connects every participant again by itself. The recovery plan after a crash does the same, and so does a rollback: after its restart, the engine runs the offline steps of every offline unit it brought back, journaled as `rollback/<unit>:<step>`. Taking a unit offline from running, or bringing it online, has no round: nothing restarts, and every step is safe, so the plan runs at once. Offline units are not seeded; a unit coming online is seeded after it is connected. Only a kind with `connectivity` steps can be offline: asking for the sv unit is refused, by `applyChanges` and again by the planner.

The same spec and decisions always build the same steps with the same ids. `plans.json` keeps each plan's spec and decisions, which is how an operation is rebuilt after a crash.

## Running a plan

- Safe steps run as soon as the plan is made. The plan stops at the first disruptive or destructive step that is not approved, and waits. An approval names steps and the spec revision; the engine journals it.
- Each step is probe, act, probe. The act gets the step's deadline through its `AbortSignal`; a probe that cannot answer is `unknown`, never `not-done`. A step whose act finished but whose effect is not there fails.
- Every Docker call a step makes carries the step's signal and at most the time the step has left: the engine hands each probe and act a driver bound to them (`boundDriver`). Status reads use 10-second calls.
- The journal gets `step-started` before a step begins and `step-finished` after state is saved.
- Right before a round's first `apply` step, the layout renders the units that should run, are not condemned, have their onboarding secret when they need one, and do not join in a later round. `ctx.rendered` is null in `prepare` steps.
- After a round's last apply step, `state.ready` records the configuration and its units. The engine is the only writer: a layout's steps leave it alone. After a rollback, `state.ready` keeps the configuration it named, unless rendering it again gave another one, which is then recorded.
- When an apply step fails, the validators that were joining are condemned, the configuration in `state.ready` is rendered again, and the layout's `apply()` steps run with it (journaled as `rollback/<step>`). `rolled-back` is journaled when they succeed.
- Cancel aborts the running step and stops the plan. A removal that has condemned its unit is carried to completion and cannot be cancelled.
- A new change replaces a plan that has not started a disruptive or destructive step, and carries its requested run intents. Otherwise the change is refused with `busy`.

## Resuming

On start the engine reads the journal. The latest operation without `operation-finished` is rebuilt from its plan record. Steps the journal finished are done. A step that started and did not finish is probed again: done, run again, or, when its probe answers `unknown`, `uncertain`. An uncertain step waits; approving it runs it again. A failure that was being handled is handled again, rollback included. An uncertain step takes a decision (`decide`, model `STEP_DECISIONS`): `rerun` approves it again; `mark-done` journals it as finished and goes on; `reset` clears its unit's seed records and cancels the plan, so the next plan applies the unit's seed from the start. A removal that has condemned its unit is neither cancelled nor reset. A plan that had not committed to a disruptive or destructive step is cancelled when the spec on disk changed meanwhile.

## Supervision

Containers run with `restart: "no"`, so nothing starts by itself (PLAN.md section 7.8). The daemon calls `supervise()` every 15 seconds. When a host of the running configuration crashed, exiting with a code other than 0 or 143, while the network should run and no plan is open, it makes a plan that starts the hosts again with the configuration state says they run: safe, so it runs at once, and listed like any other plan. Pending edits to the spec are not applied by it. At most three such plans within thirty minutes (`RECOVERY_LIMIT`); after that the hosts stay interrupted until someone acts. Hosts stopped from outside, every one exiting with 0 or 143 as when Docker restarts, are never started again by themselves: they show as interrupted, and a plan from the spec, or `up`, starts them.

## Following the network

`subscribe(listener)` is how features follow the network without polling it. A new subscriber gets the current snapshot soon after it subscribes, then every snapshot that differs from the last one it got, compared without `observedAt`. Snapshots are derived once for every subscriber and the event stream, one at a time and in order: after each step of a plan, and every `followIntervalMs` (5 seconds by default) while anyone follows, so a crash or an outside change is seen. While both a subscriber and an event stream watch, status is polled at the shorter of their intervals. A snapshot that cannot be derived, such as while the spec does not parse, is not delivered.

## Collectors

The daemon gives each collector its own `CollectorReport` from one `CollectorRegistry`, named `<feature>/<collector>`. `status()` lists what every collector last reported, each report replacing that collector's earlier one, in the order the collectors started; a collector that has reported nothing is not listed. `headers()` asks every index a collector reported, newest first, each offset once. A collector started again starts its report over.

## Status

A plan is refused when the network's Compose project holds containers of another network: they are found by label with `RuntimeDriver.listProjects` (`ownership.ts`).

`deriveSnapshot` asks Docker for the containers of the configuration that last became ready, and the unit kinds' probes for each unit whose hosts run. Docker not answering makes hosts and units `unknown`. A host whose memory Docker could not measure has `memoryMiB` null, and then the network's memory total is null too: unknown, never a smaller sum. In the shared layout a unit is never `interrupted` or `stray`: when its hosts are down while it should run, the unit is `stopped` with that reason in `statusDetail`, and the hosts are `interrupted`. While a plan restarts the hosts, their units carry `activity: "restarting"`. A removed unit is listed only in `departed`.

Links are confirmed on the validator's participant through the admin user. With one link, any connected synchronizer confirms it; with several, the synchronizer's alias must equal the target unit id. Anything not confirmed is `unknown`. For a unit whose intent is offline, the link comes from what its participant's Admin API lists as connected, the same list its kind's probe reads for its status: `stopped` when connected to none, `running` with a reason when connected again, `unknown` when the list cannot be read or there is no Admin API access.

## Decisions to review

- **The restart step.** `Layout.apply()` takes no arguments, so its steps' classes are fixed, yet what a restart costs depends on the change. The engine takes the first apply step that says what it `interrupts` (or else the first that is not safe) as the restart, and gives it the class of `Layout.classify` for that round.
- **Joining.** A unit joins when it should run and state has no identity for it and it is not in the running configuration. A unit kind's `settle` steps should record `identity`, the sv's included; otherwise its join steps are planned again (their probes then find them done).
- **Onboarding secrets.** Every kind but `sv` is left out of the rendering until it has one.
- **Parking and stopping.** A stopped validator is parked. A stopped sv unit stops the network: intents are recorded and every host stops; joins and removals wait until it runs again.
- **Offline.** An offline unit is recorded as offline before it is disconnected, and as running only after it is connected again. A failure either way leaves it offline in state, so the screen and the CLI still offer the action that retries it, and its status says what its node says. A plan from the spec with no round does not disconnect an offline unit that something connected again; asking to take it offline again does. `down` sets every unit's intent to stopped and `up` to running, so after them an offline validator runs again.
- **Removing a unit from the spec** with `remove-unit` also drops its seed entries: parties and users on it, and its place in DAR targets.
- **Rollback condemns only validators** that were joining. The sv unit is never condemned.
- **Cancelling an apply** does not roll back or condemn. The next plan converges.
