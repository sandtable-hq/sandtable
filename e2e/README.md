# e2e

Everything that runs against a real network: the qualification suites, their harness, and the spike's experiment scripts. Owned by workstream H. A feature vertical adds its own capability's suite here.

## Qualification suites

One suite per capability. A stack is qualified for a capability only when its suite passes on a real network. Results are recorded in `stacks/<stack-id>.qualification.json`.

| Suite | Proves | Status |
| --- | --- | --- |
| `lifecycle` | `minimal` comes up. Validators are added in one plan with one restart. One is parked and brought back, one is removed and re-added under the same id. An invalid node is rolled back | Written, not run yet |
| `recovery` | The daemon is killed during a change, a shared host is killed, Docker is restarted. The network converges with no duplicates. From M2 it also kills the daemon during seeding | Written, not run yet |
| `ledger` | Parties, a DAR, a two-party workflow. Each party's and validator's view is as expected. The same transaction is matched across validators | M2 |
| `permissions` | Submitting without act-as is refused. Reading without read-as is refused. Granting and revoking change the outcome | M3 |
| `privacy` | With a two-party workflow between two validators, an uninvolved third participant shows "no events", and "unknown" while it is stopped. A case with a fetch-only informee is included | M3 |
| `hosting` | `hosting.qual.ts`: the seed hosts a party on three validators with submission, confirmation, and observation. Its transactions reach every host, a user on another host reads as it, the confirmation host's submission is refused, a threshold change is a plan of seed steps with no restart after which the party cannot submit, the party goes back to one host, and a new host for a party with contracts is refused. On `qual-hosting` at port base 38000, with the hello sample's DAR | Passed on its third run, 2026-12-02 (spike F33): `splice-0.10.3` is qualified for hosting |
| `traffic` | `traffic.qual.ts`: the synchronizer's traffic parameters are read; a transaction from bank-a to bank-b, and one of a party hosted on both, have envelopes that add up to what the submitter paid, every view on one envelope, a size for each view envelope's recipients, and a view that reaches both validators; members are listed with the SV's unlimited; after a burst, what bank-a spends beyond its transactions is never negative and the burst is counted; and the stack pins where the formula comes from. On `qual-traffic` at port base 37000, with the hello sample's DAR. Milestone M5, phase T1's exit | Passed on its second attempt, 2026-12-02 (spike F34): `splice-0.10.3` is qualified for traffic |
| `multiSync` | A second synchronizer is added, two validators link to it, a contract is created there and reassigned | M4 |
| `traffic` | Paid cost is present, member totals move by at least that, a top-up happens when configured | M5 |
| `samples` | `samples/hello.qual.ts`: `sandtable start --yes` on a copy of `samples/hello` prints Sandtable's address with its token before the network is up, brings the SV, bank-a, and bank-b up and seeds issuer, alice, bob, and their users, gives in the connection contract each validator's JSON Ledger API, the parties, and a token the validator accepts, and on Ctrl-C stops Sandtable and says what of the network keeps running. Run with `npm run qualify -- samples`. Not a capability: reported, not recorded | A6. Written, not run yet |
| `deploy` | `deploy.qual.ts`: a DAR uploads and is vetted on two validators, parties are allocated once, a create commits and is idempotent. `watch.qual.ts`: watch mode refuses a changed package with an unchanged version and takes the next patch version. Both attach to a running daemon. Not a capability | Written, not run yet |
| `topology` | `topology.qual.ts`: party hosting and vetting agree with the nodes. `admin.qual.ts`: the Admin API, and taking a validator offline (E13). Both attach to a running daemon. Not a capability | Written, not run yet |
| `network` | `network.qual.ts`: the network screen's changes through the daemon's routes. `offline.qual.ts`: taking a validator offline through a plan (E13). Both attach to a running daemon. Not a capability | Written, not run yet |
| `wallet` | `wallet.qual.ts`: Sandtable's CIP-103 wallet driven over HTTP as the dApp SDK's remote adapter drives it, against a network with the hello sample's seed: connecting and each transaction approved through the session's routes, a create that runs and reports its update, a rejection, `ledgerApi` refusing to submit, and disconnecting. Attaches to a running daemon. Not a capability | Written, not run yet |
| `runtime` | The runtime driver against a real Docker, with a throwaway Compose project it removes. Not a capability | Written, not run yet |
| `shared-layout` | Each preset renders against the pinned upstream files and `docker compose config` resolves it. Starts nothing. Not a capability | Written, not run yet |
| `experiments` | Phase A0's experiments, one file each, listed in `experiments/catalog.ts`: E16, containers reaching loopback ports through `host.docker.internal`; E17, wallets and Canton Coin per validator; E18, PQS on a shared-layout participant; E19, what CN Quickstart's licensing app needs; E20, reading command completions; and milestone B's: E21, a party hosted on three participants with different permissions; E22, a decentralized namespace and a party in it; and milestone M5's: E23, a transaction's envelopes, views, and recipients, and members' traffic. All run on one network, `qual-a0` at port base 36000 (`experiments/network.ts`), and record their answers as findings (`harness/findings.ts`). An experiment passes when it answered its questions. E15, the JSON Ledger API behind the app gateway, was removed with the gateway; its findings are F21 in `docs/spike-findings.md`. Not a capability | A0. Run once: findings F22 to F26 in `docs/spike-findings.md`. E21 and E22 open milestone B, E23 milestone M5's phase T1; not run yet |

These need Docker and several gigabytes of memory, and `apps/daemon`. They are kept out of `npm test` and CI: suite files are named `*.qual.ts`, which the test glob does not match.

### Running

```
npm run qualify -- <suite>... [--stack <id>] [--no-record] [--keep]
```

For each suite the harness runs `e2e/<suite>/*.qual.ts` with `node:test`, one file at a time, in a child process. It prints each test as it ends, writes a report to `.sandtable/qualification/reports/<suite>-<time>.json`, and, when the suite is a capability, records the result in `stacks/<stack>.qualification.json` with the time, the tool versions (Node, Docker, Compose, Sandtable), and the report's path. Other entries in that file are kept. The exit code is 1 when a suite did not pass.

| Option | Does |
| --- | --- |
| `--stack <id>` | The stack to qualify. Defaults to the only manifest in `stacks/` |
| `--no-record` | Writes the report but not the qualification record, for a trial run |
| `--keep` | Leaves each suite's network running. By default a suite ends by stopping every unit through an approved plan, which keeps their data |

A suite passes only when at least one test ran, and nothing failed, was cancelled, skipped, or left as todo. A check that did not run proves nothing.

Environment for the suites:

| Variable | Meaning |
| --- | --- |
| `SANDTABLE_DAEMON_COMMAND` | How to start the daemon, split on spaces. Defaults to `node apps/daemon/src/main.ts` |
| `SANDTABLE_QUAL_DOCKER_RESTART` | A shell command that restarts Docker and returns when it answers again. Without it, the recovery suite skips its Docker restart and cannot pass |
| `SANDTABLE_QUAL_TEN_VALIDATORS` | `1` adds a lifecycle test that grows the network to ten validators. Needs the reference machine's memory |
| `SANDTABLE_QUAL_OFFLINE_MINUTES` | How long the offline scenario (E13) watches for the validator app reconnecting a disconnected participant by itself. Defaults to 5 |
| `SANDTABLE_QUAL_PRIVACY_DAR` | Path to the DAR built from `e2e/privacy/daml/` (the suite's header says how). Without it, every privacy test skips, so the suite cannot pass by accident |
| `SANDTABLE_QUAL_DAR`, `SANDTABLE_QUAL_TEMPLATE`, `SANDTABLE_QUAL_CREATE` | For the permissions suite's submission tests: a DAR, a template id in it, and a JSON create argument a single signatory can submit. Without them those tests fail and say why. The suite runs its own network, `qual-perm`, on port base 33000 |
| `SANDTABLE_QUAL_PRIVACY_PACKAGE` | The main package id of that DAR, when it cannot be read from the upload |
| `SANDTABLE_QUAL_CLI` | How the samples suite runs the CLI, split on spaces. Defaults to `node --disable-warning=ExperimentalWarning apps/cli/src/main.ts`. The suite runs `start <folder> --yes` with it, on a copy of `samples/hello` as network `qual-hello`, port base 35000 |

The harness sets `SANDTABLE_QUAL_ROOT`, `SANDTABLE_QUAL_STACK`, `SANDTABLE_QUAL_WORKDIR`, and `SANDTABLE_QUAL_KEEP` for the suites, so a suite file also runs alone: `SANDTABLE_QUAL_STACK=<id> node --test e2e/lifecycle/lifecycle.qual.ts`.

### How a suite drives the network

Only through the daemon's control API, as a user would through the UI or CLI. A suite writes its spec into `.sandtable/qualification/<suite>/sandtable.json`, starts the daemon on it, and then:

- brings the network up with a plan from the spec (`POST /api/plans/from-spec`), approved;
- changes it with `POST /api/network/changes`, approving exactly the steps that wait for approval;
- waits by polling `/api/plans/:id` and `/api/network`, which also works across a daemon restart, and follows `/api/events` to see transitions such as how many times the shared hosts restarted;
- checks each step's result for duplicates: a unit listed twice, two units sharing a participant or operator party, a departed instance listed twice.

Faults come from outside the daemon: `SIGKILL` to the daemon, `docker kill st-<network>-<host>` for a shared host, a listener on a validator's port so its host cannot start, and the operator's Docker restart command. Nothing removes data except approved removal steps.

Each suite uses its own network name and port base (`qual-life` at 30000, `qual-recovery` at 31000), away from the spike's networks.

### Assumptions to confirm with the daemon

The suites were written before `apps/daemon` existed. These points are marked "Assumes" in the code:

- The daemon starts with `--spec <path> --port <port>` and accepts the session token from `SANDTABLE_SESSION_TOKEN`. If it prints its URL with `#token=`, the harness uses the printed URL and token instead.
- It publishes `network` snapshots while a plan restarts the shared hosts, with units' activity set to `restarting`.
- It checks free ports before the restart step, so a port taken during the restart makes the restart fail and roll back.
- After a crash, it resumes an interrupted operation under the same plan id.
- It restarts a killed shared host by itself and reports the host as not running meanwhile.
- After a Docker restart it reports hosts as `interrupted`, and resuming is a plan from the spec.

### Harness

| File | Holds |
| --- | --- |
| `harness/main.ts` | `npm run qualify` |
| `harness/run.ts`, `harness/run-files.ts` | Runs a suite's files with `node:test` in a child process and decides whether it passed |
| `harness/record.ts` | The stack to qualify, the qualification record, tool versions |
| `harness/context.ts` | What a suite reads from the environment |
| `harness/suite.ts` | Opens a suite: spec, daemon, event log. Closes it: stops the network, keeping data |
| `harness/daemon.ts` | Starts, kills, and restarts the daemon |
| `harness/control.ts` | Steps through the control API, waiting, duplicate and restart checks |
| `harness/faults.ts` | Killing a host, taking a port, restarting Docker |

The harness has unit tests (`harness/*.test.ts`) that run in `npm test` without Docker: suites made of small test files, records in temporary folders, the control steps against the fixture daemon from `packages/testkit`, and `DaemonProcess` starting the fixture daemon in place of the real one.

### Adding a suite

1. Create `e2e/<capability>/` with one or more `*.qual.ts` files, named after a capability in `CAPABILITIES` (`packages/model/src/stack.ts`) so its result is recorded.
2. Open the suite with `openSuite` from `harness/suite.ts` in `before`, close it in `after`, and give it its own network name and port base.
3. Drive the network through the control API only. Use the helpers in `harness/control.ts`.
4. Never skip a scenario silently: a skipped test leaves the capability unqualified, which is the point.

## Phase A0 in one command

```
npm run a0 -- --list      # every step, with estimates, needs, downloads, and what is disruptive
npm run a0 -- --dry-run   # the read-only checks and the plan; asks and runs nothing
npm run a0                # checks, shows the plan, asks, runs, and writes one report
```

`npm run a0` runs phase A0 of PLAN.md section 18: `prepare`, the experiments in catalog order on `qual-a0` with `SANDTABLE_QUAL_KEEP=1` and then `a0-stop`, which stops `qual-a0` keeping its data, and then every suite above, one step per file where a suite has independent files, cheapest and least disruptive first and `recovery` last. It writes `.sandtable/a0/<run id>/report.md` for the maintainer to hand back. The maintainer's guide is `docs/site/contributing/live-checks.md`: what it runs, how long, what it asks, what it never does, how to resume.

How it runs each step:

- In a child process of its own process group (`a0/child.ts` runs `a0/run-step.ts`), with `node:test` and the harness's verdict (`harness/run.ts`), the harness's variables (`QUAL_ENV`, `FINDINGS_ENV`), and the run folder's `findings/`. Ctrl-C reaches only the runner, which stops the step's whole group, the daemon it started included, and then stops the step's network keeping its data through `a0/steps/stop-network.step.ts`.
- Each suite keeps its usual folder, `.sandtable/qualification/<suite>`, so a later run, or `npm run qualify`, finds the network and its daemon state.
- The suites that attach to a running daemon get one: `a0/host.ts` holds `qual-a0` (opened with `openA0Network`, as the experiments open it) for `topology`, `deploy`, `ledger`, `admin`, `watch`, and `offline`, and `qual-net` at port base 34000 for `network`, which leaves validators behind and so gets a network whose spec nothing rewrites. The session token reaches those steps in their environment only.
- It fills what the suite headers ask for: the privacy DAR, built by `prepare` with dpm in the run folder next to the `daml.yaml` the privacy suite describes; for `permissions` and `deploy`, the hello sample's committed DAR and its `Token` template, whose only signatory is the issuer (`{{a}}` as issuer and owner for permissions, `{{b}}` as owner for deploy, which makes the two-party transaction `ledger` needs); `SANDTABLE_QUAL_OFFLINE=bank-b`; the watch DAR and spec folder of the `qual-a0` copy; `SANDTABLE_UPSTREAM_DIR` for `shared-layout`; and the Docker restart command only after a yes at the prompt. Every other `SANDTABLE_` variable of the shell is dropped, except `SANDTABLE_DAEMON_COMMAND`, `SANDTABLE_QUAL_CLI`, `SANDTABLE_QUAL_OFFLINE_MINUTES`, `SANDTABLE_CATCH_UP_MS`, and `SANDTABLE_QUAL_PROTOS`, and what an experiment's catalog entry declares.
- Before each step it checks that Docker answers, that the disk stays above 2 GB with room for the step's network, and that no network an earlier step left running holds the memory; after each, it records a capability's result in `stacks/<stack>.qualification.json` and a report in `.sandtable/qualification/reports/`, as `harness/main.ts` does, and rewrites the run's report.

| File | Holds |
| --- | --- |
| `a0/main.ts` | `npm run a0`: flags, preflight, the plan and the prompt, the run folder, and the wiring |
| `a0/steps.ts` | The catalog of steps and networks, with their estimates |
| `a0/select.ts` | `--only`, `--skip`, `--resume`, and requirements |
| `a0/machine.ts`, `a0/images.ts`, `a0/upstream.ts` | What it reads about Docker, the disk, the stack's images, and the upstream files, never keeping another project's names |
| `a0/preflight.ts`, `a0/between.ts` | The checks before the run and before each step |
| `a0/plan.ts`, `a0/prompt.ts` | `--list`, the plan, and the questions |
| `a0/env.ts`, `a0/prepared.ts` | Each step's environment, and what `prepare` leaves for later steps |
| `a0/runner.ts`, `a0/child.ts`, `a0/collect.ts`, `a0/run-step.ts` | Running the steps, Ctrl-C, and stopping what is left |
| `a0/host.ts`, `a0/hosts.ts` | Holding a network open for the steps that attach to a daemon |
| `a0/run-folder.ts`, `a0/report.ts`, `a0/cleanup.ts` | The run folder, the report, and the commands it prints to free disk or remove a network |
| `a0/docker-restart.ts` | The built-in Docker Desktop restart on macOS |
| `a0/steps/*.step.ts` | The `prepare` and stop steps, run with `node:test` like the suites |

Its tests (`a0/*.test.ts`) run in `npm test` without Docker: selection, the plan and the prompt with a fake terminal, every preflight check with a fake command runner, steps made of small test files run end to end into a temporary run folder, Ctrl-C, and the report.

## Spike scripts

`spike/` holds the experiment scripts for the experiments named in PLAN.md, so that every finding in `docs/spike-findings.md` can be re-run. It keeps the formatting it was written in.
