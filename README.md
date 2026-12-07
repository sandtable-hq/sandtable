# Sandtable

A local development environment for Canton Network applications. Describe a network in one file, start it on the real Splice and Canton images, connect your app to it, and see what each transaction does on every validator, from a web UI, the command line, or a coding agent.

## Install

You need Node 22.18 or newer, and Docker with Compose 2.26 or newer and about 5 GB of memory for Docker.

```sh
npm install -g @sandtable-hq/sandtable
sandtable docs
```

`sandtable docs` opens the documentation for the version you installed, with no network connection needed. The npm package named `sandtable` is a different project.

## Try it

Copy the hello sample out of the package and start it:

```sh
cp -R "$(npm root -g)/@sandtable-hq/sandtable/samples/hello" hello
sandtable start hello
```

Sandtable checks the spec, prints the address of its web UI, and brings the network up once you approve the plan: a super validator, two validators, their parties and users, and the sample's DAR. The first start downloads several gigabytes of images. Ctrl-C stops Sandtable, and `sandtable down`, run while Sandtable runs, stops the network.

Then follow [Your first network](docs/site/start/first-network.md), which runs a token registry and two wallets on validators of their own and sends tokens between them.

## What it does

- **A network from one file.** A `sandtable.json` names the validators and the parties, users, and DARs to seed them with, or the apps the network is composed of. You commit it with your code.
- **Real nodes, changed while they run.** Upstream's images and compose files, unmodified. Add, park, and remove validators, and approve each step that interrupts a node or deletes data.
- **See every transaction.** Each validator's ledger, which participant holds which part of a transaction, topology, permissions, and the traffic each transaction paid.
- **Workflows.** Describe your app's workflows, and see each transaction matched to its step and who is expected to see it.
- **Your app and your agents.** Endpoints, party ids, and tokens for your app's UI, backend, and scripts, and an MCP server that gives a coding agent the same view.

## Documentation

Read it at **https://sandtable-hq.github.io/sandtable/**, or run `sandtable docs` for the version you installed. Good places to start:

[Overview](https://sandtable-hq.github.io/sandtable/#/start/overview) · [Install](https://sandtable-hq.github.io/sandtable/#/start/install) · [Your first network](https://sandtable-hq.github.io/sandtable/#/start/first-network) · [Connect your app](https://sandtable-hq.github.io/sandtable/#/apps/connect) · [Connect an agent](https://sandtable-hq.github.io/sandtable/#/agents/mcp) · [Limitations](https://sandtable-hq.github.io/sandtable/#/reference/limitations)

## Contributing

To run Sandtable from a checkout and change it, see [Repository and rules](docs/site/contributing/repository.md). `npm run demo` shows every screen without Docker.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Sandtable is not made or endorsed by Digital Asset or the Canton Foundation.
