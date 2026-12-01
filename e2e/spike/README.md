# spike

Scripts for the M0 experiments in the Milestones section of [PLAN.md](../../PLAN.md). They are experiments, not product code: the unit kinds, the runtime driver, and the adapters are built properly in later milestones, using what these scripts prove.

Results and decisions go to [docs/spike-findings.md](../../docs/spike-findings.md).

## Running

Everything runs from TypeScript sources with Node 22.18 or newer. No build step.

| Command | What it does | Needs Docker running |
| --- | --- | --- |
| `node e2e/spike/pin-upstream.ts <stack-id> <folder>...` | Fills the stack manifest with the checksum of every upstream file in those folders | No |
| `node e2e/spike/e1-sv.ts --config-only` | Renders the sv unit and checks the merged configuration | No |
| `node e2e/spike/e1-sv.ts` | E1. Pulls images, starts the sv unit, records ready times and memory | Yes |
| `node e2e/spike/e1-sv.ts --down` | Removes the sv unit and its data | Yes |
| `node e2e/spike/e2-validators.ts --config-only` | Renders one validator unit and checks the merged configuration and the linking rule | No |
| `node e2e/spike/e2-validators.ts --count 2 --cycles 10` | E2. Adds validators with uplinks, verifies nothing is crossed, restarts units at random | Yes, and E1 running |
| `node e2e/spike/e2-validators.ts --count 2 --down` | Removes the validators and their data | Yes |
| `node e2e/spike/e2b-naming.ts --count 3` | E2, naming half. Starts skeleton validators, which cost a few megabytes each, and asks every container what each name resolves to | Yes, and E1 running |
| `node e2e/spike/e2b-naming.ts --count 3 --down` | Removes the skeleton validators | Yes |
| `node e2e/spike/e2c-negative-control.ts <network-name>` | Links two skeletons the upstream way on a throwaway network and shows the collision. Cleans up after itself | Yes |
| `node e2e/spike/e11-packed.ts --extra 9 --canton-heap 2304 --splice-heap 1024 --participant-pool 12 --validator-pool 8` | E11. Runs the SV and ten validators in shared processes and measures memory. Stops the E1 and E2 units first | Yes |
| `node e2e/spike/e11-packed.ts --extra 9 --stop` | Stops that network, keeping its data. `--down` removes it | Yes |
| `node e2e/spike/e12-shared.ts [description.json]` | E12. Brings a shared-layout network to what the description says, in two phases on a first start. Defaults to `networks/e12.json` | Yes |
| `node e2e/spike/e12-shared.ts [description.json] --stop` | Stops it, keeping data. `--down` removes it | Yes |
| `node e2e/spike/e12-shared.ts [description.json] --approve-removal <id,...>` | Approves removing validators that are no longer in the description, which drops their databases | Yes |
| `node e2e/spike/e4-interrupt.ts [--only c1,...]` | E4. Adds validators while crashing at named points, resumes, and checks for duplicates. Ends with a rollback | Yes, and E12 running |
| `node e2e/spike/e5-lifecycle.ts [--only cleanup,lifecycle]` | E5 and E13. Refused and approved removal, park, bring back, re-add under the same id | Yes, and E12 running |
| `node e2e/spike/e6-read-paths.ts [description.json]` | E6. Creates a tap and a transfer offer through the wallet API, then reads them from four participants | Yes, and E12 running |
| `node --test e2e/spike/lib/shared.test.ts` | Unit tests for the shared-layout renderer | No |

Remove validators before the sv unit. The `--down` commands delete ledger data. E1 and E2 build the isolated layout, and E11 the shared layout. The two do not fit in memory together.

## Layout

```
lib/
  sh.ts        runs commands with a minimal environment
  yaml.ts      writes YAML, including the !override tag
  paths.ts     where generated files and the upstream cache live
  stack.ts     reads the stack manifest, fetches and verifies upstream files
  units.ts     renders the sv and validator units
  compose.ts   invokes Compose, resolves and checks the merged configuration, reads memory
  probe.ts     HTTP probes and waiting
  shared.ts    renders the shared layout. Pure, with tests in shared.test.ts
  token.ts     Ledger API tokens for local networks
networks/      network descriptions for e12-shared.ts
```

Everything written at run time goes under `.workbench/`, which is git-ignored. The spike ran before the project was named Sandtable, and keeps that folder and its `wb-` names so its results and resources stay where they are:

```
.workbench/cache/upstream/<stack-id>/      verified upstream files, never edited
.workbench/spike/<network>/units/<unit>/   overlay.yaml, unit.env, compose.args.json, effective.json
.workbench/spike/results/                  one JSON file per experiment run
```
