# Limitations

What Sandtable does not do, or does only in part, so you know before you rely on it.

- **No release yet.** Sandtable is not published on npm. Run it from a checkout of its repository, or install the package built from it. See [Install](../start/install.md).
- **Docker, on your machine.** Networks run with Docker Compose on the machine where Sandtable runs. Sandtable is built and measured on macOS with Apple silicon. Linux should work, and has not been tried.
- **One network at a time, with one SV and one synchronizer.** Every validator and every app uses the network's one synchronizer. A second synchronizer, and moving contracts between synchronizers, are not supported.
- **One Splice version.** Networks run Splice 0.10.3 with Canton 3.7.4. See [Stacks](../concepts/stacks.md).
- **The shared layout only.** Every Canton node shares one process, and every Splice app another, so adding, parking, or removing a validator restarts both: every node is away for a minute or two. Running each node in a process of its own is not available. See [The shared layout](../concepts/shared-layout.md).
- **The seed creates parties, users, and DARs, not contracts.** Create contracts with your app's own scripts, through the endpoints and tokens [Connect](../apps/connect.md) gives you, or with Deploy's **Submit**. See [Seed](../concepts/seed.md).
- **Traffic is not measured.** The Ledger screen shows what a transaction paid in traffic when the node reports it. Nothing adds it up or estimates it.
- **Demo credentials.** Tokens are signed with upstream's public demo secret, and every network uses upstream's demo settings. Never point Sandtable at anything of real value. See [Security](security.md).
