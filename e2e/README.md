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
| `multiSync` | A second synchronizer is added, two validators link to it, a contract is created there and reassigned | M4 |
| `traffic` | Paid cost is present, member totals move by at least that, a top-up happens when configured | M5 |
| `examples` | `sandtable open --yes` opens `examples/hello` with its app served and connected. Driven through the app gateway with the example's client module, the issuer, alice, and bob run its three steps, and each step is checked on the ledger and in the privacy view. Not a capability: reported, not recorded | A2. Written, not run yet |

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
| `SANDTABLE_QUAL_CLI` | How the examples suite runs the CLI, split on spaces. Defaults to `node apps/cli/src/main.ts`. The suite runs `open <folder> --yes` with it, on a copy of the example as network `qual-hello`, port base 35000 |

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

## Spike scripts

`spike/` holds the experiment scripts for the experiments named in PLAN.md, so that every finding in `docs/spike-findings.md` can be re-run. It keeps the formatting it was written in.
