# presets

Ready-made specs that users can start from. All use the shared layout.

Planned:

| File | Network | Memory at idle |
| --- | --- | --- |
| `minimal.json` | The SV and one validator | About 5.1 GB, measured |
| `three-validators.json` | The SV and three validators | About 5.8 GB by the memory model |
| `ten-validators.json` | The SV and ten validators | About 6.9 GB, measured |
| `two-validators-private-sync.json` | The SV, two validators, and one private synchronizer. Milestone M4 | Not measured |

Measurements are from the spike on the reference machine. See `docs/spike-findings.md`.

Every preset must come up from a clean machine with only Docker and Node installed and is exercised by a qualification suite. The spec schema is defined in `packages/contracts`. Owned by workstream A.
