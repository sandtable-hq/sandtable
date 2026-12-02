# Sandtable

A local development environment for Canton Network applications. Like the sand table planners lay out to play a scenario through before the real thing, it gives you a local network to connect your own apps to: you describe the network in one file, start it with one command on real Splice and Canton images, connect your app's UI, backend, and scripts to it, add and remove nodes while it runs, and inspect topology, ledger projections, and permissions from a UI.

Status: M1 and M2 are built, and M3 but for seed scripts, on fakes and recorded output: the daemon, the CLI, the web UI, the shared layout, seed, deploy with forms from DAR types, the ledger and privacy views, topology from the Ledger and Admin APIs, permissions, taking a validator offline, the Connect screen and `sandtable env`, a CIP-103 wallet for the dApps you test, `sandtable start`, and agent access through MCP. App specs, apps on the network view, and filtering every screen by app are planned. Qualification against a live network is next. `npm run demo` shows every screen without Docker. See [What is built](docs/site/start/status.md).

## Start here

- [PLAN.md](PLAN.md): what we are building, the architecture, milestones, and the workstreams.
- [AGENTS.md](AGENTS.md): rules every contributor and coding agent follows.
- [dependency-allowlist.json](dependency-allowlist.json): the complete set of packages this project may depend on.
- [docs/site](docs/site/start/overview.md): the user documentation, including how to [run your first network](docs/site/start/first-network.md), how to [connect your app](docs/site/apps/connect.md), and how to [connect a coding agent over MCP](docs/site/agents/mcp.md). `npm run docs` serves it at http://127.0.0.1:5180, and `npm run build -w apps/docs` builds it into `apps/docs/dist`.

## Try it

With Docker running and Node 22.18 or newer, and the `sandtable` command set up from a checkout as [Install](docs/site/start/install.md) shows, from the repository's root:

```
sandtable start samples/hello                     # the hello sample: an SV, two validators, parties, users, and a DAR
```

`start` checks the folder's `sandtable.json` and the DARs it names, starts Sandtable for the folder in the foreground, prints the address of Sandtable's UI, and brings the network up once you approve the plan (`--yes` approves without asking). Connect your app from the UI's Connect screen, or with `sandtable env`. Ctrl-C stops Sandtable; the network's containers keep running until you run `sandtable down` while Sandtable runs. For a network of your own, write or copy a `sandtable.json` into a folder and run `sandtable start <folder>`.

The npm package, `@ericnordelo/sandtable`, is built from this repository with `npm run package`, which writes `release/ericnordelo-sandtable-<version>.tgz`. It is not published yet. Installed, its commands are `sandtable` and `sandtable-mcp`. `sandtable` on npm is an unrelated package, so do not run `npx sandtable` outside a checkout of this repository: `npx @ericnordelo/sandtable` is this one.

## Run it step by step

With Docker running and Node 22.18 or newer, from the repository:

```
npm install
npm run build -w apps/web                         # the UI the daemon serves; optional, the API works without it
mkdir -p my-net && cp presets/minimal.json my-net/sandtable.json
node apps/daemon/src/main.ts --spec my-net/sandtable.json
```

This runs the daemon by itself, which `sandtable start` does for you. The daemon listens on 127.0.0.1 and prints a URL such as `http://127.0.0.1:52011/#token=...`. Open it in a browser: the token in the fragment is this session's key, so keep it to yourself. On its first start the daemon fetches the upstream files the stack pins into `my-net/.sandtable/cache/upstream/` and checks each against the manifest. Nothing starts until you ask.

In another terminal, the CLI finds the daemon through `my-net/.sandtable/<network>/daemon.json`:

```
sandtable up --root my-net                    # create and start the network: prints what it interrupts, approves, follows it
sandtable status --root my-net
sandtable plan --root my-net                  # after editing sandtable.json by hand
sandtable approve <plan> --root my-net        # approves every step that waits, after printing what each interrupts or loses
sandtable logs validator-1 --root my-net
sandtable env --root my-net                   # endpoints, party ids, users, and tokens for your application
sandtable env --format dotenv --out .env --root my-net   # the same as SANDTABLE_* variables; --template fills in your own file
sandtable down --root my-net                  # stop every node, keeping data
sandtable help                                # every command, the features' included
```

Steps that delete data, such as removing a validator, run only after you approve them by name, or with `up --approve-destructive`. `presets/ten-validators.json` is the larger network; see the memory budgets below.

## See it without Docker

```
npm install
npm run demo                                      # or: npm run demo -- --scenario busy
```

The demo runs the real daemon, layout, unit kinds, and features on the testkit's fake Docker and fake nodes. It brings up an SV and three validators (`bank-a`, `bank-b`, `issuer`) through the daemon's own API, seeds parties, users, and a DAR, and submits about forty transactions, so every screen has something to show. With `--scenario busy`, `issuer` is also parked and a plan that adds `bank-c` waits for approval. It listens on port 4600 (`--port 0` for any free port) and prints the URL with the token. The daemon serves the UI when `apps/web/dist` exists; otherwise run the dev server against it, as the demo prints:

```
SANDTABLE_DAEMON_URL=http://127.0.0.1:4600 npm run dev -w apps/web
```

and open `http://127.0.0.1:5173/#token=<token>`. The CLI works too, with the `--root` the demo prints. Ctrl-C stops it and removes its temporary folder. Nothing in it is a real node: see `apps/daemon/README.md` for what it does not show.

## Layout

| Directory | Purpose |
| --- | --- |
| `apps/` | Runnable programs: daemon, web UI, CLI, MCP server for agents, documentation site |
| `packages/` | Shared libraries: model, runtime driver, Canton adapters, services, store, UI kit, testkit |
| `units/` | One folder per node kind (sv, validator, synchronizer): what a node needs |
| `layouts/` | How nodes map to processes. The default shares processes |
| `features/` | One folder per feature, with separate shared, server, and web entry points |
| `stacks/` | One manifest and one qualification record per supported Splice/Canton/SDK version |
| `presets/` | Ready-made network specs |
| `samples/` | Ready-made projects to try Sandtable with: `samples/hello`, a network spec with a Daml model and its DAR |
| `fixtures/` | Recorded API responses per stack, used by tests |
| `e2e/` | Qualification suites that run against a real network, and the M0 experiment scripts |
| `tools/` | Maintenance scripts: upgrade automation, repository checks, and the npm package's build |
| `docs/` | Findings, and the user documentation in `docs/site` |

Each directory has a README describing what belongs in it and who owns it.

## Requirements

- Node 22.18 or newer. Node code runs from TypeScript sources without a build step; the npm package is a release artifact compiled from them (`npm run package`, see `tools/package/README.md`).
- Docker with Compose 2.26 or newer.
- Memory: an SV and ten validators measured 6.9 GB at idle. See the budgets in PLAN.md.
