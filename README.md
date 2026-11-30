# Canton Workbench

A local development environment for Canton Network applications: describe a network in one file, run it on real Splice and Canton images, add and remove nodes while it runs, and inspect topology, ledger projections, permissions, and traffic from a UI.

Status: planning. No code yet. The next step is the M0 spike described in the plan.

## Start here

- [PLAN.md](PLAN.md): what we are building, the architecture, milestones, and the workstreams.
- [AGENTS.md](AGENTS.md): rules every contributor and coding agent follows.
- [dependency-allowlist.json](dependency-allowlist.json): the complete set of packages this project may depend on.

## Layout

| Directory | Purpose |
| --- | --- |
| `apps/` | Runnable programs: daemon, web UI, desktop shell, CLI |
| `packages/` | Shared libraries: contracts, runtime driver, Canton adapters, services, store, UI kit, testkit |
| `units/` | One folder per node kind (sv, validator, synchronizer): what a node needs |
| `layouts/` | How nodes map to processes. The default shares processes |
| `features/` | One folder per feature, with separate shared, server, and web entry points |
| `stacks/` | One manifest and one qualification record per supported Splice/Canton/SDK version |
| `presets/` | Ready-made network specs |
| `fixtures/` | Recorded API responses per stack, used by tests |
| `e2e/` | Qualification suites that run against a real network, and the M0 experiment scripts |
| `tools/` | Maintenance scripts: upgrade automation and repository checks |
| `docs/` | Findings and user documentation |

Each directory has a README describing what belongs in it and who owns it.

## Requirements

- Node 22.18 or newer. Node code runs from TypeScript sources without a build step.
- Docker with Compose 2.26 or newer.
- Memory: an SV and ten validators measured 6.9 GB at idle. See the budgets in PLAN.md.
