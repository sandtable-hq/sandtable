# units

One folder per node kind. A unit is one node and its private dependencies, run as its own Compose project named `wb-<network>-<unit>` on a shared Docker network.

| Folder | Contains | Built from |
| --- | --- | --- |
| `sv/` | SV app, Scan, sequencer, mediator, participant, Postgres. Provides the Splice global synchronizer | Splice release bundle SV compose, to be confirmed in M0 |
| `validator/` | Participant, validator app, Postgres, optional wallet and ANS UIs | Splice release bundle validator compose plus one overlay |
| `synchronizer/` | Sequencer, mediator, Postgres, one-shot bootstrap container | Our own small compose using the Canton images |

Each folder exports one `UnitKind` implementation: `render`, `join`, `leave`, `health`, `endpoints`.

Rules:

- Use the upstream compose file unmodified and add one generated overlay for ports and network.
- A unit kind does not import another unit kind.
- Adding, stopping, or removing a unit must not restart any other unit.

Owned by workstream A.
