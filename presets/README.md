# presets

Ready-made network specs, `sandtable.json` at `sandtable/v2`, that users can start from. All use the shared layout and the pinned stack.

| File | Network | Memory at idle |
| --- | --- | --- |
| `minimal.json` | The SV `global` and one validator, `validator-1` | About 5.1 GB, measured. Pre-flight estimates 4.5 GB |
| `ten-validators.json` | The SV `global` and ten validators, `validator-1` to `validator-10` | About 6.3 to 6.9 GB, measured (spike, F13 and F18). Pre-flight estimates 7.2 GB |

Planned:

| File | Network | Memory at idle |
| --- | --- | --- |
| `three-validators.json` | The SV and three validators | About 4.7 GB, measured in E12 |
| `two-validators-private-sync.json` | The SV, two validators, and one private synchronizer. Milestone M4 | Not measured |

Measurements are from the spike on the reference machine. See `docs/spike-findings.md`.

Each preset names its stack by id, which is the one place outside `stacks/` where a stack's version appears: a spec must name the stack it runs.

`layouts/shared/src/presets.test.ts` checks that every preset parses, names the pinned stack, renders without problems, and passes pre-flight on the reference machine. Every preset must also come up from a clean machine with only Docker and Node installed, which the lifecycle qualification suite exercises. The spec schema is defined in `packages/model` (`src/spec.ts`). Owned by workstream A.
