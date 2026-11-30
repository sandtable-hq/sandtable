# presets

Ready-made NetSpec files that users can start from.

Planned:

| File | Network |
| --- | --- |
| `minimal.json` | One sv unit and one validator |
| `three-validators.json` | One sv unit and three validators, the shape of upstream LocalNet |
| `two-validators-private-sync.json` | One sv unit, two validators, and one private synchronizer |

Every preset must come up from a clean machine with only Docker installed, and is exercised by the conformance suite. The NetSpec schema is defined in `packages/contracts`. Owned by workstream A.
