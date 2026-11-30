# stacks

Two files per supported upstream version:

| File | Holds |
| --- | --- |
| `<stack-id>.json` | The stack manifest: Splice, Canton, and Daml SDK versions, the upstream repository, tag, and folder, the OpenAPI bundle with its checksum, the Canton proto source, the minimum Compose version, and a checksum for every upstream file a unit kind reads or imitates, including `start.sh` |
| `<stack-id>.qualification.json` | Which capabilities this stack is qualified for, with the date, tool versions, and suite results |

This is the only place upstream version strings may appear.

A stack is supported per capability, not as a whole. The UI and CLI disable or label a capability that is not qualified on the active stack.

Supported stacks follow what MainNet, TestNet, and DevNet currently run. New manifests are produced by `tools/stack-bump` and qualified by the suites in `e2e/`.

The schemas are defined in `packages/contracts`. Owned by workstream A.
