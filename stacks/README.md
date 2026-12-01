# stacks

Two files per supported upstream version:

| File | Holds |
| --- | --- |
| `<stack-id>.json` | The stack manifest (`StackManifestSchema` in `packages/model/src/stack.ts`): Splice, Canton, and Daml SDK versions, the upstream repository, tag, and folder, the minimum Compose version, and a checksum for every upstream file a unit kind reads or imitates, including `start.sh`, and, under `protos`, a checksum for every `.proto` file of the Admin API inside the stack's `canton` image. The OpenAPI bundle is not pinned yet |
| `<stack-id>.bump.md` | The review report `tools/stack-bump` writes with a new manifest: what changed upstream since the previous stack |
| `<stack-id>.qualification.json` | Which capabilities this stack is qualified for, with the date, tool versions, and suite results |

This is the only place upstream version strings may appear.

A stack is supported per capability, not as a whole. The UI and CLI disable or label a capability that is not qualified on the active stack.

Supported stacks follow what MainNet, TestNet, and DevNet currently run. New manifests are produced by `tools/stack-bump` and qualified by the suites in `e2e/`.

The schemas are defined in `packages/model` (`src/stack.ts`). Owned by workstream A.

## Admin API protos

The `.proto` files ship inside the `canton` image at `/app/protobuf`, not in the upstream repository (spike, F19). `protos.files` pins each of the 152 `.proto` files there by sha256; the other files in that folder (`buf.yaml`, a README, one Scala file) are not pinned and not kept. `packages/runtime` copies them out of the local image into `.sandtable/cache/protos/<stack id>/` and verifies them before the Admin API client loads them. They are pinned by file rather than by the image digest because the lock pins the image, and a file checksum also catches a local image that is not the pinned one.

For `splice-0.10.3`, the checksums were computed from the copy the spike made of `/app/protobuf` in `ghcr.io/digital-asset/decentralized-canton-sync/docker/canton:0.10.3` (local image id `sha256:bba18405a08f...`, repo digest `sha256:50981186b779...`).
