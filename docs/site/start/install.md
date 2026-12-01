# Install

Sandtable is an npm package. Run it with `npx`, install it in a project, or run it from a checkout of its repository.

## Requirements

| What | Version | Why |
| --- | --- | --- |
| Node | 22.18 or newer | Runs the CLI, the daemon, and the MCP server |
| Docker with Compose | Compose 2.26 or newer | Runs the network. Not needed for the demo, `check`, or `new` |
| Memory for Docker | About 5 GB for an SV and one validator, plus about 0.3 GB per further validator | Docker Desktop's VM must have it. See [Memory](#memory) |
| Disk | Several gigabytes | For the Splice and Canton images |
| git | Any recent version | Only to open an example from a git URL: Sandtable clones it with your git |

The reference machine is an Apple M1 Pro with 16 GB of memory, with 7.65 GiB given to Docker. macOS is the platform Sandtable is built on; the daemon and the web UI should run on Linux too.

## With npx

Nothing to install first:

```sh
npx sandtable open hello                               # the hello example that ships with Sandtable
npx sandtable open https://github.com/<org>/<example>  # an example from its repository
npx sandtable new my-example                           # an example of your own, from the template
npx sandtable help                                     # every command
```

`npx` downloads the package once and keeps it in npm's cache. The package holds the CLI, the daemon, and the MCP server, compiled to JavaScript, the web UI, the stack manifests, the presets, the example template, and the hello example. It is never written to: `open hello` copies the example into your Sandtable home, `~/Sandtable` (or `SANDTABLE_HOME`), and `new` into the folder you name. See [Using the CLI](../cli/guide.md#start-with-the-examples-that-ship-with-sandtable).

`sandtable open` starts Sandtable's daemon for the example itself and stops it when you press Ctrl-C.

## In a project

To keep one version of Sandtable with your application's code, install it as a development dependency:

```sh
npm install --save-dev sandtable
npx sandtable help
```

The package installs two commands: `sandtable`, the CLI, and `sandtable-mcp`, the MCP server that coding agents start (see [Connect an agent](../agents/mcp.md)). The setup the Agents screen hands out names the MCP server of the package the daemon runs from, by its full path, with the Node that runs the daemon.

To run the daemon on its own for a project, as [Your first network](first-network.md) does:

```sh
npx sandtable daemon --root my-net
```

It runs in the foreground, prints the address of the UI, and stops on Ctrl-C. Every flag goes to the daemon. When no daemon runs, `sandtable status` and the other commands print this command, and the daemon's full path for starting it with Node directly. The presets the first network starts from are in `node_modules/sandtable/presets/`.

## From a checkout

To change Sandtable, or to run what is not released yet, run it from its repository. Node runs the TypeScript sources directly, with no build step:

```sh
git clone <the repository's address> sandtable
cd sandtable
npm install
```

`npm install` installs the few packages Sandtable depends on, such as React, Vite, zod, and the gRPC libraries. `dependency-allowlist.json` lists them all. Everything else is written in the repository.

The daemon serves the web UI from `apps/web/dist` when it exists. Build it once, and again after you pull changes to the UI:

```sh
npm run build -w apps/web
```

Without it, the daemon serves only its API, and you can run the UI's dev server instead. See [Opening the UI](../ui/opening.md).

From the repository, `npx sandtable` finds the CLI, `apps/cli/src/main.ts`:

```sh
npx sandtable help
npx sandtable open hello
```

You can also run it with Node directly: `node apps/cli/src/main.ts help`. The daemon is `node apps/daemon/src/main.ts`. A checkout and the package behave the same: `open hello` and `new` copy from the repository's `examples/`.

To build the package yourself, see [Build the package](../contributing/repository.md#build-the-package).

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

- [Open an example](../apps/open.md), such as `npx sandtable open hello`.
- [Try the demo](demo.md), which needs no Docker. It runs from a checkout.
- [Run your first network](first-network.md).
