# Limitations

This page lists what Sandtable does not do, or does only in part, so that you know before you rely on it.

- **Private releases.** Each release is a package attached to a GitHub release of the private `sandtable-hq/sandtable` repository, so installing it needs read access there. The npm registry does not have it. See [Install](../start/install.md).
- **Docker, on your machine.** Networks run with Docker Compose on the machine where Sandtable runs. Sandtable is built and measured on macOS with Apple silicon. Linux should work, but it has not been tried.
- **One network at a time, with one SV and one synchronizer.** Every validator and every app uses the network's one synchronizer. Sandtable does not support a second synchronizer, or moving contracts between synchronizers.
- **One Splice version.** Networks run Splice 0.10.3 with Canton 3.7.4. See [Stacks](../concepts/stacks.md).
- **The shared layout only.** Every Canton node shares one process and every Splice app shares another, so adding, parking, or removing a validator restarts both, and every node is away for a minute or two. You cannot run each node in a process of its own. See [The shared layout](../concepts/shared-layout.md).
- **The seed creates parties, users, and DARs, not contracts.** Create contracts with your app's own scripts, through the endpoints and tokens [Connect](../apps/connect.md) gives you, or with Deploy's **Submit**. See [Seed](../concepts/seed.md).
- **Workflows show the design and each transaction's step, not runs.** The [Workflows screen](../ui/workflows.md) draws each workflow spec, and the Ledger's Live view [matches transactions to steps](../apps/workflows.md#matching-transactions). Sandtable does not group the transactions into runs, bind roles to parties, or compare who saw each step with what the spec expects yet. Workflow specs are read from files kept with the app; one listed by URL is reported, not downloaded.
- **Matching covers what the index holds.** Steps are matched from the oldest update Sandtable's index holds, and matching starts over when the daemon restarts. A step whose earlier step happened before that is placed by its action and conditions alone, so it can be unplaced.
- **Traffic is not projected to MainNet.** The [Traffic screen](../ui/traffic.md) shows what each transaction cost on this network and prices those bytes at MainNet's fees. It does not yet recompute a transaction for MainNet's mediators and SVs, or price a workload of many transactions.
- **Demo credentials.** Tokens are signed with upstream's public demo secret, and every network uses upstream's demo settings, so never point Sandtable at anything of real value. See [Security](security.md).
