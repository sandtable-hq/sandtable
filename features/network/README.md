# features/network

The network feature (milestones M1 and M3, PLAN.md sections 6.5 to 6.8 and 7.2 to 7.5): the network view, and from it adding, parking, bringing back, and removing validators, each through a plan that runs only once approved, and taking a validator offline and bringing it back online, which restart nothing. A unit's logs, endpoints, and token. Owned by the network vertical of workstream G.

| Entry point | What it is |
| --- | --- |
| `shared/` | The rules the server, the CLI, and the screen share: the memory estimate, checks for new validator ids, what each action interrupts, loses, and keeps, the feature's routes, and its CLI commands |
| `server/` | `ServerModule` named `network`: a memory estimate and six change routes for the CLI |
| `web/` | `WebModule` named `network`, at `/network` in the main navigation |

`web/` and `server/` never import each other. Both import `shared/`, which imports nothing from Node or the browser.

## The screen

`/network` shows the SV, the validators, and their links in one picture, with observed status, activity (such as `restarting`), and which shared process each unit runs in. Each app in the snapshot's `apps` (PLAN.md v6, phase A7) is drawn as a named outline around its validators, which the view places next to each other; `AppPanel.tsx` is its panel. Below it: the selected unit's logs, a table of units with how many have each status and which endpoints answer without a token, one of departed instances, and memory. On the right: the selected unit, the plan in view, and recent plans. A plan or unit opened from further down the page is scrolled into view. Below 1100px wide the right side comes right after the picture.

| Path | Shows |
| --- | --- |
| `/network` | The overview |
| `/network/units/<id>` | A unit: its panel on the right, its logs under the picture. A unit removed while selected shows as the departed instance it became |
| `/network/apps/<id>` | An app: where its spec is, its validators with their status, and the parties, users, and DARs it declares |
| `/network/departed/<instance id>` | A departed instance |
| `/network/add` | The form that adds validators |
| `?plan=<id>` on any of these | Keeps that plan in view until it is closed. Without it, the running plan is shown, else the one that waits |

### Asking for a change

Every change goes through the core and comes back as a plan. Nothing disruptive or destructive runs until that plan is approved.

1. **Ask.** Add validators takes one or more ids in one change, so the plan restarts the shared processes once. Each id is checked with the model's naming rules (`names.ts`) against the network, and against validators a waiting plan already adds. The memory estimate shows before asking: 4200 MiB plus 300 MiB per running validator, against what Docker has. Park, bring back, and remove open a dialog that states what the plan will do, interrupt, lose, and keep (`shared/actions.ts`). A removal names what it deletes: the unit's two databases with its ledger data and keys, its onboarding secret, and its port block. Its license, topology transactions, and party hostings stay on the synchronizer.
2. **Plan.** The screen sends `POST /api/network/changes` with the spec revision it was showing. The daemon writes the change into `sandtable.json` and answers with the plan for the new revision, which the screen keeps in view. If another plan waits, the screen says that the new revision cancels it and that the new plan carries every change that has not run.
3. **Approve.** The plan shows its steps, their classes, what each interrupts or loses, the restart with its expected time, and the memory estimate. The approval dialog lists exactly the step ids it approves and the spec revision they belong to, and sends that as the `Approval`. A plan with a destructive step needs a box ticked first. A plan made for an older revision cannot be approved: the screen offers a plan from the spec instead.
4. **Progress.** As `plan` events arrive, the panel shows how many steps ended, the step that runs, and, during the restart, a clock against the expected time. The plan has no start times, so a screen opened during the restart says "at least". Failed and uncertain steps are named with their reasons.
5. **Cancel.** Cancelling says what stops, what finishes anyway, and that the change stays in `sandtable.json`. When the spec is ahead of what runs and no plan waits for it, the screen says so and offers a plan from the spec.

### Taking a validator offline

A validator taken offline keeps running in the shared processes, and its participant is disconnected from its synchronizers through the Admin API (PLAN.md section 6.7). Nothing restarts, and nothing is lost. The daemon keeps it as the run intent `offline`, so it stays offline across restarts of the daemon and of the shared processes: any plan that starts or restarts them disconnects it again afterwards.

- **Take offline.** Offered for a running validator. The dialog says what it interrupts before anything is asked for: the validator stops seeing and confirming transactions, and its apps get errors, until it is brought online; transactions that need one of its parties to confirm them do not complete meanwhile; no other node is interrupted; nothing is lost. Its plan, `set-intent offline`, records the intent and then disconnects the participant. Every step is safe, so it runs as soon as it is made, and the plan panel shows it as usual.
- **Bring online.** Offered for an offline validator. It interrupts nothing: its plan connects the participant again and then records the intent as running, so a synchronizer that does not answer leaves it offline, with the action still offered.
- **Status.** The daemon reads the participant's connections from its Admin API. An offline validator reads `stopped` with the word "offline" next to it, and its link is drawn disconnected. If its node says it is connected again, which would answer the open question of spike E13 (does its validator app reconnect it by itself?), it reads `running` or `degraded` with "should be offline", and **Take offline again** is offered. When the connections cannot be read, it is `unknown`, never offline by guess.
- An offline validator can be parked. It is brought online, not brought back. The sv unit cannot be taken offline: its nodes are the synchronizer every validator connects to.

### A unit

Status with the daemon's reason, intent ("stopped (parked)" for a validator in the shared layout, "offline (disconnected)" for one taken offline), whether it is in the spec, the processes it runs in, ports, instance, participant id, and operator party, each with a copy button. Its actions, or why one cannot be asked for now. Endpoints with copy buttons and a warning for every endpoint with no auth. Its admin token from `GET /api/env`, masked until shown, with the audience and a note that upstream's public secret signs it. Its logs from `GET /api/units/:id/logs` as a tail of the newest 500 lines, filtered by level or text. The control API has no log stream, so following reads again every three seconds while the tab is visible. Lines the daemon could not tie to the unit are marked.

### What it reads

Only core routes: `network`, `plans`, `plan`, `changeNetwork`, `approvePlan`, `cancelPlan`, `planFromSpec`, `env`, and `unitLogs`. The network and the plans are read under the model's `CORE_QUERY_KEYS`, which the shell keeps current from the event stream. Env and logs are cached under `network/env` and `network/logs/<id>`. The network, the plans, and the env are checked in full with the model's `NetworkSnapshotSchema`, `PlanSchema`, and `EnvSchema`; logs for the shape the screen reads. A failed read shows the last known state with the error, never an empty network.

### Without a daemon

`npm run dev -w apps/web` serves the screen on the shell's in-page mock daemon (`apps/web/src/mock`), which answers every route above. Checked in the browser on 2026-11-30: three validators added in one plan with one restart, the approval naming its one step, progress through the restart, a removal approved by its two steps leaving a departed instance, a park planned and cancelled, and a plan made again from the spec.

## The server module

The core owns the network's own routes, and the screen needs nothing more. The CLI does: a `CliCommand` passes plain arguments into the path, the query, or a flat body, and `POST /api/network/changes` needs the spec revision and a list of tagged changes. So the module adds routes that take plain arguments, read the current revision, and ask `NetworkService.change` for the change the screen would make. Their answer is the same plan, waiting for approval.

| Route | Does |
| --- | --- |
| `GET /api/network/estimate?validators=<n>` | The memory estimate for the SV and `n` running validators, against what Docker has: `fits`, `tight` (above 85%), `exceeds` (pre-flight refuses or warns), or `unknown`. Without `n`, the network as it runs. Changes nothing |
| `POST /api/network/validators` with `{ "ids": "bank-c,bank-d" }` | A plan that adds the validators. Ids may also be a list |
| `POST /api/network/units/:id/park` | A plan that parks the validator |
| `POST /api/network/units/:id/resume` | A plan that brings the parked validator back |
| `POST /api/network/units/:id/offline` with `{ "confirm": true }` | A plan that takes the validator offline, which runs at once. Without `confirm`, it changes nothing and answers with what going offline interrupts. Answers `{ unit, action, statement, plan }`, `plan` null without `confirm` |
| `POST /api/network/units/:id/online` | A plan that brings the offline validator back online, which runs at once. Same answer |
| `POST /api/network/units/:id/remove` | A plan that removes the validator |

Handlers report failures with `RouteError(code, message, details)` (`server/errors.ts`), whose code is one of the model's `API_ERROR_CODES`. The model is gaining its own `RouteError`; this one goes when it arrives.

## CLI commands

Declared in `shared/cli.ts` as `cliCommands`. Each summary says what the command interrupts or loses once its plan is approved. Taking a validator offline needs no approval, because its plan is safe, so `offline` asks for `--confirm` instead: without it, it prints what going offline interrupts.

| Command | Route |
| --- | --- |
| `add <ids>` | `POST /api/network/validators` |
| `park <id>`, `resume <id>`, `remove <id>` | `POST /api/network/units/:id/park`, `/resume`, `/remove` |
| `offline <id> [--confirm]` | `POST /api/network/units/:id/offline`. Without `--confirm`, prints what going offline interrupts and changes nothing |
| `online <id>` | `POST /api/network/units/:id/online` |
| `estimate [validators]` | `GET /api/network/estimate` |
| `logs <id>` | the core's `GET /api/units/:id/logs` |
| `env` | the core's `GET /api/env` |

Approving and cancelling plans are core commands, not this feature's.

## The memory estimate

`shared/estimate.ts` holds its own copy of the shared layout's estimate (`estimateMiB` in `layouts/shared`): 4200 MiB for the SV and the shared processes, plus 300 MiB per running validator (PLAN.md section 3). A feature cannot import a layout. If the layout's numbers change, change these with them. A validator counts as running while its intent is running or offline, whatever its status, because it keeps its place in the shared processes. Only a parked one does not. The daemon's pre-flight decides before anything starts; this estimate is what a person sees before asking.

## Tests

```sh
node --test features/network/**/*.test.ts   # or the root npm test
```

Everything runs under Node without Docker. `shared/fixtures.ts` holds hand-written test data in the model's shapes; recorded fixtures will come from `packages/testkit`. The screen's logic lives in pure modules (`web/view-model.ts`, `plans.ts`, `logs.ts`, `api.ts`) tested under Node. The web tests are type-checked with Node types by `apps/web/tsconfig.node.json`.

`e2e/network/offline.qual.ts` is spike E13 as a qualification scenario: it takes a validator offline through these routes, watches for a few minutes whether anything connects it again by itself, records the answer, and brings it back online. See its header.

The qualification suite, `e2e/network/network.qual.ts`, runs the UI part of the M1 exit against a real daemon: three validators added by one plan with one restart, one parked and brought back with the same identity, one removed after approving exactly its plan's steps. It changes the network and deletes data, so it runs only with `SANDTABLE_QUALIFY=network` and the daemon's address, token, and network name, and it leaves the validators it kept for a person to remove.

## Not done yet

- **Whether a validator stays offline** depends on spike E13, which `e2e/network/offline.qual.ts` answers on a live network. Until then, status says what the node says.
- **The mock daemon** in `apps/web/src/mock` does not know the `offline` intent: it treats a `set-intent offline` like bringing a validator back. The screen's logic is tested under Node instead.
- **What a removal loses, read from the live node** (PLAN.md section 7.4: hosted parties, active contracts, packages) is for the daemon's plan to say. The screen shows the plan's `loses` as it comes.
- **Run again, mark done, or reset** for an uncertain step have no route yet. The screen names the choices and offers none.
- **Logs** are read again every three seconds. A stream, or a route that takes a starting point, would replace that.
