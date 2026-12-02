# Checking against live nodes

`npm test` checks Sandtable against fakes and recorded node output. What only a running network can show, that each capability of a stack really works and the answers to phase A0's open questions, is checked by the qualification suites in `e2e/` and the phase A0 experiments. `npm run a0` runs all of them with one command on your machine, and writes one report for you to hand back.

This page is for the maintainer who runs it.

## Run it

```sh
npm run a0 -- --list       # every step, with estimates and needs; touches nothing
npm run a0 -- --dry-run    # checks the machine and prints the plan; asks and runs nothing
npm run a0                 # checks, shows the plan, asks, then runs
```

Run it in a terminal: it asks before it starts anything. The whole run takes about three hours and forty minutes; the experiments alone, `e16` to `a0-stop`, about 22 minutes. Every figure it shows is an estimate from measurements on the reference machine, by the spike and by phase A0's first run, not a promise.

## What it runs

The steps run one at a time, each in its own process. Only one network runs at a time.

| Steps | What they prove | Network (port base) |
| --- | --- | --- |
| `prepare` | The stack's upstream files are cached and verified, and the privacy suite's DAR is built with dpm | none |
| `e16` to `e22` | The questions of phase A0's experiments, and of milestone B's, E21 and E22, each answer recorded as a finding, a "no" included. `npm run a0 -- --only e21,e22` runs milestone B's alone, in about 6 minutes | `qual-a0` (36000) |
| `a0-stop` | `qual-a0` is stopped through the control API, its data kept | `qual-a0` |
| `shared-layout`, `runtime` | Rendering against the pinned files, and the runtime driver against a throwaway Compose project | none |
| `topology`, `deploy`, `ledger`, `admin`, `watch`, `offline` | Reads, a DAR and a two-party transaction, the Admin API, watch mode, and taking a validator offline | `qual-a0`, which the runner starts again and holds for them |
| `permissions` | Rights are refused and granted as the node says | `qual-perm` (33000) |
| `samples` | `sandtable start --yes` prints Sandtable's address, brings a copy of `samples/hello` up and seeds it, gives a token the node accepts, and on Ctrl-C says what keeps running | `qual-hello` (35000) |
| `privacy` | What each participant sees of a workflow | `qual-privacy` (32000) |
| `hosting` | A party on three validators with their permissions: who holds its transactions, who may submit, a hosting change without a restart, and a new host refused for a party with contracts | `qual-hosting` (38000) |
| `network` | Adding, parking, and removing validators through the daemon's routes | `qual-net` (34000), held by the runner |
| `lifecycle` | A network comes up, grows, parks, removes, and rolls back | `qual-life` (30000) |
| `recovery` | Crashes of the daemon and of a host, and a Docker restart | `qual-recovery` (31000) |

The cheapest and least disruptive steps come first, and `recovery`, with its Docker restart, last. `npm run a0 -- --list` shows each step's files, what it needs, what it downloads, and the environment it gets.

## What it needs

| What | How much |
| --- | --- |
| Docker memory | About 6 GB free for the largest step: about 4.2 GB for the SV and its shared processes, 0.3 GB per validator, and what an experiment starts beside them. `--list` gives each step's figure. Ten validators (`--ten-validators`) need about 7.2 GB |
| Free disk | About 1 GB for each of the seven networks it makes, which keep their data when stopped, and the stack's images if they are not there yet. The run keeps 2 GB free |
| Tools | Node 22.18 or later, Docker Compose at or above the stack's minimum, git, and dpm: with a Daml SDK for the privacy DAR, and with the SDK the hello sample's `daml.yaml` names for the `watch` step |

## Before anything runs

First it checks the machine. The checks change nothing, and each says ok, warn, or blocking:

- Node, Docker, Compose, and Docker's memory and CPUs against the largest step.
- Other running containers, counted with the memory they use. Their names are never read into the output or the report.
- Free disk inside Docker, against what the run adds. It is read with `df` in a throwaway container of one of the stack's images, which is never pulled and is removed when it ends: on Docker Desktop that disk can be full while your computer still has room. It also shows what `docker system df` says Docker stores. The same check runs before every step.
- The stack's images, present or to pull, with their sizes, and the stack's upstream files.
- Every network's ports on 127.0.0.1, and networks an earlier run left behind.
- dpm and its SDKs, git, and how Docker would be restarted.

A blocking problem stops it. A warning stops it too, unless you add `--force`.

Then it prints the plan: the steps in order with their estimates and the total, the peak memory, the disk the run adds, every download with its size and source, and the networks it leaves stopped with their data. Last, it asks:

- **The privacy DAR's SDK.** When dpm does not have the stack's Daml SDK, whether to build the DAR with the newest one it has. Installing the stack's SDK instead is a download you run yourself: `dpm install <version>`.
- **An experiment's download.** E18 runs Digital Asset's PQS image, about 305 MB from Digital Asset's public registry, and pulls it only if you say yes here. Setting `SANDTABLE_QUAL_PQS_PULL=1` in your shell answers it in advance. Without it, E18 answers only what needs no download, so it does not pass.
- **Restarting Docker**, only with `--restart-docker`. Restarting Docker stops every container on this machine, Sandtable's or not. Containers with a restart policy start again; the others stay stopped until you start them. The default is no, and `--yes` never answers this question.
- **`Run these N steps? [y/N]`**

Without a terminal it runs only with `--yes`, and then it says no to restarting Docker.

## Flags

| Flag | Does |
| --- | --- |
| `--list` | Prints every step, its estimates, needs, downloads, and what it disrupts, and exits. Touches nothing |
| `--preflight` | Runs the checks, which change nothing, and exits |
| `--dry-run` | Runs the checks, prints the plan, and exits. Asks and runs nothing |
| `--only <ids>` | Runs only these steps, comma-separated. A step's requirement comes along: `privacy` brings `prepare` |
| `--skip <ids>` | Leaves these steps out |
| `--resume` | Runs again the steps the latest run did not pass, into its folder |
| `--yes` | Accepts the plan without asking. Never accepts restarting Docker |
| `--restart-docker` | Offers the recovery suite's Docker restart, asked separately. Without it, that test is skipped and `recovery` cannot pass |
| `--ten-validators` | Grows the lifecycle suite's network to ten validators, when the checks say the memory is there |
| `--keep` | Leaves each network running at the end. With 8 GB, only one network fits: use it with one network's steps |
| `--force` | Starts despite warnings, never despite a blocking problem |

## While it runs

It prints a line for each test as it ends and a line for each step with its time and result. A step that runs past its limit, three times its estimate and at least 30 minutes, is stopped and does not pass; its line says how many of its tests had finished, and how they did. A step that fails does not stop the run. The run stops only when the machine cannot take the next step, and says which: Docker does not answer, the disk would fall under 2 GB, or a network an earlier step left running holds the memory and cannot be stopped. When it stops for the disk, it says what takes the space and the commands that free it, each saying what it deletes.

Press Ctrl-C to stop. It ends the current step, stops that step's network keeping its data, stops the networks it holds, and writes the report so far. Press Ctrl-C again to skip stopping the networks and leave everything as it is.

## Resume

```sh
npm run a0 -- --resume
```

runs the steps the latest run did not pass, into the same folder, and keeps what passed. `--only` and `--skip` narrow it further. It checks the machine and asks again; a yes to restarting Docker is never carried over.

> **Note** Running `lifecycle` or `privacy` again brings its network back to the suite's starting spec, which removes the validators the last attempt added, with their data on that test network. `network` cannot pass twice on the same `qual-net`: remove `qual-net` first, as the report says.

## What it never does

- Delete anything outside the networks it makes. Inside them, the suites remove the validators they add through approved plans, and the runtime suite removes the throwaway project it made. Removing a network is up to you: the report lists the commands.
- Restart Docker without `--restart-docker` and your yes.
- Download anything the plan does not list, or install an SDK.
- Name another project's containers, images, or volumes in what it prints or writes.
- Write a token into a log, a finding, or the report.

## What it leaves

| Where | What |
| --- | --- |
| `.sandtable/a0/<run id>/` | The run folder, readable by you only: `plan.json`, `logs/` with a log per step and per held network, `findings/` from the experiments, `prepare/` with the privacy DAR, `report.json`, and `report.md` |
| `.sandtable/a0/latest` | The latest run's id, which `--resume` continues |
| `.sandtable/qualification/<suite>/` | Each network's spec, lock, state, and daemon log. A later run reuses the network and its data |
| `.sandtable/qualification/reports/` | A report per step, as `npm run qualify` writes |
| `stacks/<stack>.qualification.json` | The result of each capability's suite: lifecycle, recovery, ledger, permissions, and privacy |

The networks stay stopped with their data. Each takes about 1 GB.

## What to hand back

Give `.sandtable/a0/<run id>/report.md` to the agent. Its last line says the same. It holds when the run ran and with which versions, Docker's memory and CPUs, the disk before and after, each step's result with every failure's message, what the tests printed, each experiment's findings as a table, the disk each network takes, and what is left with the commands to remove it. Paths in it are relative to the repository, and nothing secret is in it.
