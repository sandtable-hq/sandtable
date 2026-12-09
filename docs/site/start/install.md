# Install

Install Sandtable from npm, where it is the package `@sandtable-hq/sandtable`. To work on Sandtable itself, run it from a checkout instead, as [From a checkout](#from-a-checkout) describes.

## Requirements

| What | Version | Why |
| --- | --- | --- |
| Node | 22.18 or newer | Runs the CLI, the daemon, and the MCP server |
| Docker with Compose | Compose 2.26 or newer | Runs the network. Not needed for `check` or the demo |
| Memory for Docker | About 5 GB for an SV and one validator, plus about 0.3 GB per further validator | Docker Desktop's VM must have it. See [Memory](#memory) |
| Disk | Several gigabytes | For the Splice and Canton images, which the first start pulls |
| `dpm` | The one your Daml project uses | Builds your own Daml projects, and watch mode runs it. The hello sample ships its DAR built, so it needs none |

The reference machine is an Apple M1 Pro with 16 GB of memory, of which 7.65 GiB is given to Docker. Sandtable is built and tested on macOS. The daemon and the web UI should also run on Linux.

## With npm

Install the package globally:

```sh
npm install -g @sandtable-hq/sandtable
```

The package gives you two commands: `sandtable`, and `sandtable-mcp`, which coding agents start (see [Connect an agent](../agents/mcp.md)). `sandtable mcp` runs the same server. It holds the CLI, the daemon, the MCP server, the web UI, these docs, the stack manifests, the presets, and the hello sample.

`sandtable docs` opens these docs in your browser, from the copy in the package, so they always describe the version you installed and need no network connection. `sandtable docs start/first-network` opens a page, and `--print` prints the address instead of opening it.

To try the hello sample, copy it out of the package into a folder of your own, because Sandtable keeps a network's state next to its spec. Then check it and start it:

```sh
cp -R "$(npm root -g)/@sandtable-hq/sandtable/samples/hello" hello
sandtable check hello   # checks the spec and its DAR, without starting anything
sandtable start hello
```

[Your first network](first-network.md) walks through what happens next.

`sandtable --version` prints the version you have installed. To update, run `npm install -g @sandtable-hq/sandtable@latest`. To remove Sandtable, first delete the networks you no longer need, because uninstalling leaves their containers and volumes behind. `sandtable list` shows every network on this machine with the size of its volumes, `sandtable destroy <folder>` deletes one, and `sandtable destroy --orphaned` deletes what is left of networks whose folder is gone. See [Removing networks](../cli/guide.md#removing-networks). Then run `npm uninstall -g @sandtable-hq/sandtable`.

> **Warning** The npm package named `sandtable` is an unrelated project that also installs a `sandtable` command. If both are installed globally, they replace each other's command, so uninstall that one. For the same reason, `npx sandtable` runs the other project, and `npx @sandtable-hq/sandtable` runs this one.

## The sandtable command

Every page of these docs runs the CLI as `sandtable`. The package installs that command. In a checkout, you set it up as an alias, as below.

`sandtable start <folder>` takes a project folder with a `sandtable.json`, or the spec file itself. It checks the spec, starts Sandtable's daemon for the folder, and stays in the foreground. It then prints the address of the web UI and brings the network up once you approve the plan. Ctrl-C stops Sandtable, and the network's containers keep running.

To run the daemon by itself for a project, without bringing the network up:

```sh
sandtable daemon --root my-net
```

It runs in the foreground, prints the address of the UI, and stops on Ctrl-C. Every flag you pass goes to the daemon. When no daemon is running, `sandtable status` and the other commands print this command, along with the daemon's full path so you can start it with Node directly.

## From a checkout

To work on Sandtable, run it from a checkout of the repository. Node runs the TypeScript sources directly, with no build step:

```sh
git clone https://github.com/sandtable-hq/sandtable.git
cd sandtable
npm install
```

`npm install` installs the few packages Sandtable depends on, such as React, Vite, zod, and the gRPC libraries, and `dependency-allowlist.json` lists them all. Everything else is written in the repository itself.

The daemon serves the web UI from `apps/web/dist` when that folder exists. Build it once, and build it again whenever you pull changes to the UI:

```sh
npm run build -w apps/web
```

Without the build, the daemon serves only its API, and you can run the UI's dev server instead. See [Opening the UI](../ui/opening.md). If the build is older than the UI's sources, the daemon and `sandtable start` point that out when they start.

Set up an alias that makes `sandtable` run your checkout's CLI. Run this in the repository's root, and add the line it prints to your shell's profile (`~/.zshrc` or `~/.bashrc`) to keep the alias:

```sh
echo "alias sandtable=\"node --disable-warning=ExperimentalWarning $PWD/apps/cli/src/main.ts\""
```

Then, from the repository's root:

```sh
sandtable help
sandtable check samples/hello   # checks the hello sample's spec and DAR, without starting anything
sandtable start samples/hello
```

`samples/hello/README.md` describes the hello sample. Inside the repository, `npx sandtable` finds the checkout's CLI. You can also run the daemon as `node apps/daemon/src/main.ts`, and the MCP server as `node apps/mcp/src/main.ts`.

To build the package a release ships, see [Build the package](../contributing/repository.md#build-the-package).

## Sandtable's home

Sandtable keeps what it fetches for you in one folder, `~/Sandtable`. Set `SANDTABLE_HOME` to keep it somewhere else. It holds two things:

- `cache/sha256/`: each DAR a spec names by URL, which `sandtable start` and `sandtable check` download once and store under its sha256. See [Seed](../concepts/seed.md#dars).
- `networks/`: MainNet's prices, when you refresh them on the Traffic screen or with `sandtable traffic refresh`. See [Refreshing the prices](../ui/traffic.md#refreshing-the-prices).

## Memory

In the shared layout, Sandtable estimates 4200 MiB for the SV and the shared processes, plus 300 MiB for each running validator. On the reference machine, networks used this much memory at idle:

| Network | Memory |
| --- | --- |
| SV and 1 validator | 5.1 GB |
| SV and 3 validators | 4.7 GB |
| SV and 10 validators | 6.3 to 6.9 GB |

Before it starts anything, the daemon checks that Docker answers, that Compose is new enough, that Docker has the memory the network needs, and that the network's ports are free. If any of these checks fails, nothing starts, and the plan says why. If the plan asks for more memory, give Docker more in Docker Desktop's settings.

> **Tip** `sandtable estimate <validators>` prints the estimate for a number of running validators against what Docker has, before you add them.

## Next

- [Run your first network](first-network.md) with `sandtable start`.
- Learn Sandtable with a coding agent before you have a network: `claude mcp add --transport stdio sandtable-docs -- sandtable mcp --docs-only` gives it these docs. See [Learn Sandtable with an agent](../agents/mcp.md#learn-sandtable-with-an-agent).
- [Connect your app](../apps/connect.md) to the network.
