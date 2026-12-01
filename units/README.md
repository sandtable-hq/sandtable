# units

One folder per node kind. A unit kind says what a node needs. It never refers to containers or Compose: turning needs into processes is the job of a layout, in `layouts/`.

| Folder | Contributes | Based on |
| --- | --- | --- |
| `sv/` | The SV's participant, sequencer, and mediator. The SV app, Scan, and the SV's own validator app | Upstream LocalNet's `sv` role files, unmodified |
| `validator/` | One participant, one Splice validator app, two databases | About 25 generated lines, modeled on upstream's `app-user` role files |
| `synchronizer/` | A sequencer, a mediator, and a one-shot bootstrap. Milestone M4 | Modeled on upstream's second synchronizer |

Each folder is a package that exports one `UnitKind` implementation: `kind`, `contribute`, `steps`, `probe`. `sv/` is `@sandtable/unit-sv` and `validator/` is `@sandtable/unit-validator`. Each has a README with what it contributes and its steps.

Rules:

- `contribute` is pure. It returns configuration blocks for a Canton process and for a Splice app process, database names, ports, variables, extra configuration, and memory and connection estimates. It does no I/O.
- `steps` returns `prepare` and `settle` steps for `join`, `leave`, and `seed`. A change runs every unit's `prepare` steps, then the layout's steps, then every unit's `settle` steps. Each step probes before it acts.
- `probe` reports `unknown`, never `absent`, for a node it cannot reach.
- A block sets only what differs per node, on top of upstream's own base blocks.
- Every port a unit names is published on 127.0.0.1 and comes from the unit's own block of 100.
- A validator's party hint is derived from its unit id and must have the form `<organization>-<function>-<number>`.
- Values that reach a rendered file are stable. An onboarding secret is kept as issued, because a changed value makes Compose recreate a container.
- A unit kind does not import another unit kind.

Owned by workstream A. The synchronizer unit is owned by the synchronizers vertical.
