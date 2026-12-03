# Stacks

A stack is one set of upstream versions that Sandtable supports. It consists of a Splice release, the Canton and Daml SDK versions that go with it, and every upstream file Sandtable reads. Your spec names one in its `stack` field. Versions are kept as data, so supporting a new release means adding a stack rather than changing code.

## The manifest

Each stack is a manifest in `stacks/<stack id>.json`. It holds:

- the Splice, Canton, and Daml SDK versions,
- the upstream repository, the release tag, and the folder the files come from,
- the oldest Docker Compose version the stack supports,
- a sha256 checksum for every upstream file a unit or layout reads or imitates, such as LocalNet's compose file, its configuration, and the validator's start script,
- a checksum for each Admin API `.proto` file inside the stack's Canton image,
- where the traffic cost formula comes from, given as the Canton tag along with each source file's checksum and the lines Sandtable's copy follows. A new stack has no such entry until someone checks the formula at its tag, and until then it is not qualified for traffic.

To list the stacks Sandtable has, run `ls stacks/*.json`. The presets in `presets/` name the supported one.

## Where the files come from

- **Upstream files.** On its first start, the daemon downloads every pinned file from the stack's release tag into `.sandtable/cache/upstream/<stack id>/` in your project and checks each one against its checksum. Start the daemon with `--offline` to check only the files that are already there.
- **Images.** Docker Compose pulls the stack's images the first time the network starts. The lock has a place for each image's digest, but it does not record them yet.
- **Admin API protos.** The protos ship inside the Canton image rather than in the repository. The daemon copies them out of the local image into `.sandtable/cache/protos/<stack id>/` through a stopped temporary container, and checks every file. It never pulls an image to get them, so until a network has pulled the image, views that need the Admin API report the protos as missing.

## What the lock pins

`sandtable.lock.json` records the stack manifest's checksum, every unit's port block, and every seed DAR's checksum and main package. The manifest's checksum in turn pins every upstream file. The same spec and lock give the same topology, configuration, upstream files, ports, and seed inputs on any machine that meets the requirements.

Keys still differ every time, and so do the party ids, participant ids, synchronizer ids, and contract ids that follow from them. Record times and coin balances differ too. Read them from `sandtable env`.

## One stack per network

A network keeps the stack it was created with. Sandtable does not support moving a running network to another stack in place, so changing the stack means making a new network.

## Supported, per capability

A stack is qualified capability by capability, such as lifecycle, ledger, permissions, and privacy, rather than supported as a whole. Each capability is qualified by suites that run against a real network and record their results next to the manifest. Those suites are written but have not been run yet.

## New releases

`tools/stack-bump` makes the manifest for a new Splice release from the previous one, and writes a report of every upstream file that changed, for a reviewer to read before the new stack is qualified.
