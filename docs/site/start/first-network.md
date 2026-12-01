# Your first network

This page brings up a real network: an SV and one validator, on the Splice and Canton images, in Docker. You need Docker running and the [requirements](install.md#requirements) met.

## 1. Make a project

A project is a folder with a `sandtable.json`, the spec. Start from the smallest preset:

```sh
mkdir -p my-net
cp presets/minimal.json my-net/sandtable.json
```

The commands on this page run from a checkout of the repository. With Sandtable installed in a project (see [Install](install.md#in-a-project)), the preset is `node_modules/sandtable/presets/minimal.json` and the daemon starts with `npx sandtable daemon --root my-net`.

It names the network `minimal`, an SV called `global`, and one validator, `validator-1`. In your own application's repository, put `sandtable.json` next to your code and commit it. [The spec](../concepts/spec.md) explains every part.

## 2. Start the daemon

The daemon owns the network. Start it for your project and leave it running:

```sh
npx sandtable daemon --root my-net
```

That is the same as `node apps/daemon/src/main.ts --root my-net` from a checkout. It prints the address of the web UI, with a token:

```text
Sandtable, network minimal. Env tokens are signed for ledger-api-user.
  http://127.0.0.1:52011/#token=...
```

On its first start the daemon downloads the upstream files its stack pins into `my-net/.sandtable/cache/upstream/`, and checks each one against the stack's checksums. That needs a connection to GitHub. Nothing starts until you ask.

The daemon also writes its port and token to `my-net/.sandtable/minimal/daemon.json`, readable by you only, which is how the CLI finds it.

## 3. Bring the network up

In another terminal:

```sh
npx sandtable up --root my-net
```

`up` makes a plan that creates and starts every unit, prints it with what each step interrupts or loses, and asks before it approves anything:

```text
Approve and run these steps? [y/N]
```

Answer `y`, and `up` follows the plan until it is done. Without a terminal to ask at, pass `--yes`.

The first start takes a while:

- Docker Compose downloads the stack's images, several gigabytes.
- The network starts in two phases. The SV comes up first, which took about 135 seconds on the reference machine. Then the validator joins with an onboarding secret the SV issues.
- The daemon checks memory, Compose, and ports first, and refuses with the reason if one fails.

## 4. Look at it

```sh
npx sandtable status --root my-net
```

```text
Network minimal (net-05f7b61a4620), spec 1a8a9e2ca1fb, applied
Hosts
  postgres  running  376 MiB
  canton    running  2320 MiB of 2776
  splice    running  1825 MiB of 2368
Units
  global       sv         running  ports 20000
  validator-1  validator  running  ports 20100
```

Or open the address the daemon printed. The [Network screen](../ui/network.md) shows the same, with each node's endpoints, token, and logs.

## 5. Connect your application

```sh
npx sandtable env --root my-net
```

`env` prints, as JSON, every unit's endpoints, the party ids your aliases resolved to, the users the spec seeds, and an admin token for each participant. Party ids differ on every network, so read them from here rather than writing them into your application. Every endpoint listens on 127.0.0.1.

The same values come as a `.env` file, or filled into a config file of your own, and a token for any ledger user is one command away:

```sh
npx sandtable env --format dotenv --out .env --root my-net
npx sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
npx sandtable token ledger-api-user --on validator-1 --root my-net
```

The **Connect** screen shows them per validator, with snippets. [Connect your app](../apps/connect.md) walks through it, for a backend and for a browser UI.

## 6. Change it

Add a validator, from the Network screen's **Add validators**, or from the command line:

```sh
npx sandtable add bank-a --root my-net
```

`add` writes the change into `sandtable.json` and makes a plan. Adding a validator restarts the shared processes, which interrupts every node for a minute or two, so the plan waits for your approval. `add` prints the plan as JSON. Approve it by its `id`:

```sh
npx sandtable approve <plan> --root my-net --wait
```

`approve` prints what the steps interrupt before it approves them. You can also edit `sandtable.json` by hand and run `npx sandtable plan --root my-net`: a hand edit does nothing until you ask for a plan.

## 7. Stop it

```sh
npx sandtable down --root my-net
```

`down` stops every node and keeps its data. `up` starts them again with the same identities.

Stopping the daemon with Ctrl-C leaves the network as it is. Start the daemon again to manage it: it picks up where it left off, and resumes an operation that was interrupted.

> **Note** Removing a validator deletes its databases, with its ledger data and keys. Sandtable runs such a step only after you approve it by name. See [Plans and approvals](../concepts/plans.md).

## Next

- [Concepts](../concepts/spec.md): the spec, units, plans, run intents, and seed.
- [Using the CLI](../cli/guide.md) and the [command reference](../cli/reference.md).
- [Connect an agent (MCP)](../agents/mcp.md) to let Claude Code, Cursor, or another coding agent use your network.
- [Troubleshooting](../reference/troubleshooting.md) if something does not come up.
