# Install

You run Sandtable from its repository. There is no package to install yet: Node runs its TypeScript sources directly.

## Requirements

| What | Version | Why |
| --- | --- | --- |
| Node | 22.18 or newer | Runs the daemon, the CLI, and the tools from TypeScript sources, with no build step |
| Docker with Compose | Compose 2.26 or newer | Runs the network. Not needed for the demo |
| Memory for Docker | About 5 GB for an SV and one validator, plus about 0.3 GB per further validator | Docker Desktop's VM must have it. See [Memory](#memory) |
| Disk | Several gigabytes | For the Splice and Canton images |

The reference machine is an Apple M1 Pro with 16 GB of memory, with 7.65 GiB given to Docker. macOS is the platform Sandtable is built on; the daemon and the web UI should run on Linux too.

## Get the code

```sh
git clone <the repository's address> sandtable
cd sandtable
npm install
```

`npm install` installs the few packages Sandtable depends on, such as React, Vite, zod, and the gRPC libraries. `dependency-allowlist.json` lists them all. Everything else is written in the repository.

## Build the web UI

The daemon serves the web UI from `apps/web/dist` when it exists. Build it once, and again after you pull changes to the UI:

```sh
npm run build -w apps/web
```

Without it, the daemon serves only its API, and you can run the UI's dev server instead. See [Opening the UI](../ui/opening.md).

## Run the CLI

The command line is `sandtable`. From the repository, `npx` finds it:

```sh
npx sandtable help
```

You can also run it with Node directly: `node apps/cli/src/main.ts help`.

## Memory

In the shared layout, Sandtable estimates 4200 MiB for the SV and the shared processes, plus 300 MiB for each running validator. Measured at idle on the reference machine:

| Network | Memory |
| --- | --- |
| SV and 1 validator | 5.1 GB |
| SV and 3 validators | 4.7 GB |
| SV and 10 validators | 6.3 to 6.9 GB |

Before it starts anything, the daemon checks that Docker answers, that Compose is new enough, that Docker has the memory the network needs, and that the network's ports are free. If one fails, nothing starts, and the plan says why. Give Docker more memory in Docker Desktop's settings if it asks for it.

> **Tip** `sandtable estimate <validators>` prints the estimate for a number of running validators against what Docker has, before you add them.

## Next

- [Try the demo](demo.md), which needs no Docker.
- [Run your first network](first-network.md).
