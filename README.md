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
| `packages/` | Shared libraries: contracts, runtime driver, Canton adapters, store, UI kit |
| `units/` | One folder per node kind (sv, validator, synchronizer) |
| `features/` | One folder per feature, holding its API routes, collectors, and UI panel |
| `stacks/` | One manifest per supported Splice/Canton/SDK version |
| `presets/` | Ready-made network specs |
| `fixtures/` | Recorded API responses per stack, used by tests |
| `e2e/` | Conformance suite that runs against a real network |
| `tools/` | Maintenance scripts, including upgrade automation |
| `docs/` | Findings and user documentation |

Each directory has a README describing what belongs in it and who owns it.

## Requirements

- Node 22 or newer
- Docker with the Compose plugin
