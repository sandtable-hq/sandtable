# stacks

One StackManifest JSON file per supported upstream version, for example `splice-0.10.3.json`. A manifest pins the Splice, Canton, and Daml SDK versions, the release bundle and OpenAPI bundle with checksums, the Canton proto source, and capability flags.

This is the only place upstream version strings may appear.

Supported stacks follow what MainNet, TestNet, and DevNet currently run. New manifests are produced by `tools/stack-bump` and must pass the conformance suite in `e2e/`.

The manifest schema is defined in `packages/contracts`. Owned by workstream A.
