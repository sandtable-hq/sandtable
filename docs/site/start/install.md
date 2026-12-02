# Install

Run Sandtable from a checkout of its repository, with the `sandtable` command set up as below. An npm package, `@ericnordelo/sandtable`, is built from the repository, but it is not published yet.

## Requirements

| What | Version | Why |
| --- | --- | --- |
| Node | 22.18 or newer | Runs the CLI, the daemon, and the MCP server |
| Docker with Compose | Compose 2.26 or newer | Runs the network. Not needed for the demo or `check` |
| Memory for Docker | About 5 GB for an SV and one validator, plus about 0.3 GB per further validator | Docker Desktop's VM must have it. See [Memory](#memory) |
| Disk | Several gigabytes | For the Splice and Canton images |

The reference machine is an Apple M1 Pro with 16 GB of memory, with 7.65 GiB given to Docker. macOS is the platform Sandtable is built on; the daemon and the web UI should run on Linux too.

## From a checkout

Node runs the TypeScript sources directly, with no build step:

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

Without it, the daemon serves only its API, and you can run the UI's dev server instead. See [Opening the UI](../ui/opening.md). When the build is older than the UI's sources, the daemon and `sandtable start` say so when they start.

## The sandtable command

Every page of these docs runs the CLI as `sandtable`. Make that command run your checkout's CLI with an alias. Run this in the repository's root, and add the line it prints to your shell's profile (`~/.zshrc` or `~/.bashrc`) to keep it:

```sh
echo "alias sandtable=\"node --disable-warning=ExperimentalWarning $PWD/apps/cli/src/main.ts\""
```

Then:

```sh
sandtable help
sandtable check samples/hello   # checks the hello sample's spec and DAR, without starting anything
sandtable start samples/hello   # starts it: run from the repository's root
```

`sandtable start <folder>` takes a project folder with a `sandtable.json`, or the spec file itself. It checks the spec, starts Sandtable's daemon for the folder and stays in the foreground, prints the address of the web UI, and brings the network up once you approve the plan. Ctrl-C stops Sandtable; the network's containers keep running. [Your first network](first-network.md) walks through it. The hello sample is described in `samples/hello/README.md`.

> **Warning** Do not run `npx sandtable` outside the repository. Inside it, `npx` finds the checkout's CLI. Anywhere else it downloads the npm package named `sandtable`, which is an unrelated project. Sandtable's package is `@ericnordelo/sandtable`.

To run the daemon by itself for a project, without bringing the network up:

```sh
sandtable daemon --root my-net
```

It runs in the foreground, prints the address of the UI, and stops on Ctrl-C. Every flag goes to the daemon. When no daemon runs, `sandtable status` and the other commands print this command, and the daemon's full path for starting it with Node directly. The daemon is also `node apps/daemon/src/main.ts`, and the MCP server that coding agents start is `node apps/mcp/src/main.ts` (see [Connect an agent](../agents/mcp.md)).

## Sandtable's home

When a spec names a DAR by URL, `sandtable start` and `sandtable check` download it once and keep it, by its sha256, in `~/Sandtable/cache/sha256`. Set `SANDTABLE_HOME` to keep it elsewhere. Nothing else is written there. See [Seed](../concepts/seed.md#dars).

## The npm package

`npm run package` builds the package, `@ericnordelo/sandtable`, into `release/ericnordelo-sandtable-<version>.tgz`: the CLI, the daemon, and the MCP server compiled to JavaScript, the web UI, the stack manifests, the presets, and the hello sample in `samples/hello`. Installed, it gives two commands, `sandtable` and `sandtable-mcp`, and behaves as a checkout does. It is not published yet: until it is, install the tarball itself, with `npm install -g ./release/ericnordelo-sandtable-<version>.tgz`. Once it is, `npm install -g @ericnordelo/sandtable` installs it, and `npx @ericnordelo/sandtable <command>` runs `sandtable` without installing it. Copy a sample out of the package into a folder of your own before you start it:

```sh
cp -R "$(npm root -g)/@ericnordelo/sandtable/samples/hello" hello
sandtable start hello
```

If the unrelated `sandtable` package is installed globally too, the two `sandtable` commands replace each other. Uninstall one of them.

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

- [Run your first network](first-network.md) with `sandtable start`.
- [Connect your app](../apps/connect.md) to the network.
