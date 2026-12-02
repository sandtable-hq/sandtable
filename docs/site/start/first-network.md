# Your first network

This page brings up a real network: an SV and one validator, on the Splice and Canton images, in Docker. You need Docker running and the [requirements](install.md#requirements) met.

## 1. Make a project

A project is a folder with a `sandtable.json`, the spec. Start from the smallest preset:

```sh
mkdir -p my-net
cp presets/minimal.json my-net/sandtable.json
```

The commands on this page run from a checkout of the repository, with the `sandtable` command set up as [Install](install.md#the-sandtable-command) shows. From the installed npm package, the preset is in the package's `presets/` folder.

It names the network `minimal`, an SV called `global`, and one validator, `validator-1`. In your own application's repository, put `sandtable.json` next to your code and commit it. [The spec](../concepts/spec.md) explains every part.

For a network with two validators, parties, users, and a DAR already in its seed, start the hello sample instead: `sandtable start samples/hello`.

## 2. Start it

```sh
sandtable start my-net
```

`start` takes the project's folder, or its spec file. It checks the spec first: when the spec has problems, it lists each one with its path and starts nothing. To check a project without starting it, run `sandtable check my-net`.

Then it starts Sandtable's daemon for the folder, and stays in the foreground. As soon as the daemon answers, it prints the address of the web UI, with a token:

```text
Starting Sandtable for network minimal in /path/to/my-net ...
Sandtable is at http://127.0.0.1:52011/#token=...
Open it to watch the network come up.

Bringing the network up:
```

On its first start the daemon downloads the upstream files its stack pins into `my-net/.sandtable/cache/upstream/`, and checks each one against the stack's checksums. That needs a connection to GitHub. The daemon also writes its port and token to `my-net/.sandtable/minimal/daemon.json`, readable by you only, which is how the CLI finds it.

`start` then makes a plan that creates and starts every unit, prints it with what each step interrupts or loses, and asks before it approves anything:

```text
Approve and run these steps? [y/N]
```

Answer `y`, and `start` follows the plan until it is done. Without a terminal to ask at, pass `--yes`. A step that deletes data is approved only with `--approve-destructive`. If you answer no, nothing is approved and Sandtable keeps running: approve the plan later on the Network screen, or with the `sandtable approve` command it prints.

The first start takes a while:

- Docker Compose downloads the stack's images, several gigabytes.
- The network starts in two phases. The SV comes up first, which took about 135 seconds on the reference machine. Then the validator joins with an onboarding secret the SV issues.
- The daemon checks memory, Compose, and ports first, and refuses with the reason if one fails.

When the network is up, `start` prints the address again and keeps Sandtable running:

```text
Sandtable: http://127.0.0.1:52011/#token=...
Connect your apps from its Connect screen, or with sandtable env.

Sandtable runs until you press Ctrl-C, which stops it. The network's containers keep running: to stop them, run sandtable down in another terminal first.
```

Leave it running, and use another terminal for the rest of this page. If a daemon already runs for the network, `start` uses it as it is: it brings the network up through that daemon, then ends and leaves the daemon running.

## 3. Look at it

```sh
sandtable status --root my-net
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

Or open the address `start` printed. The [Network screen](../ui/network.md) shows the same, with each node's endpoints, token, and logs.

## 4. Connect your application

```sh
sandtable env --root my-net
```

`env` prints, as JSON, every unit's endpoints, the party ids your aliases resolved to, the users the spec seeds, and an admin token for each participant. Party ids differ on every network, so read them from here rather than writing them into your application. Every endpoint listens on 127.0.0.1.

The same values come as a `.env` file, or filled into a config file of your own, and a token for any ledger user is one command away:

```sh
sandtable env --format dotenv --out .env --root my-net
sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
sandtable token ledger-api-user --on validator-1 --root my-net
```

The **Connect** screen shows them per validator, with snippets. [Connect your app](../apps/connect.md) walks through it, for a backend and for a browser UI.

## 5. Change it

Add a validator, from the Network screen's **Add validators**, or from the command line:

```sh
sandtable add bank-a --root my-net
```

`add` writes the change into `sandtable.json` and makes a plan. Adding a validator restarts the shared processes, which interrupts every node for a minute or two, so the plan waits for your approval. `add` prints the plan as JSON. Approve it by its `id`:

```sh
sandtable approve <plan> --root my-net --wait
```

`approve` prints what the steps interrupt before it approves them. You can also edit `sandtable.json` by hand and run `sandtable plan --root my-net`: a hand edit does nothing until you ask for a plan.

## 6. Stop it

While Sandtable runs, in another terminal:

```sh
sandtable down --root my-net
```

`down` stops every node and keeps its data. Then press Ctrl-C where `start` runs, to stop Sandtable.

Ctrl-C stops Sandtable, not the network. When units still run, `start` says so before it ends:

```text
Network minimal keeps running, with its 2 units: their containers stay up and hold their memory. To stop them, keeping their data, run sandtable down while Sandtable runs: start it again with sandtable start.
```

Run `sandtable start my-net` again to manage the network. The daemon picks up where it left off and resumes an operation that was interrupted, and the plan brings back any unit that is not running, with the same identities.

> **Note** Removing a validator deletes its databases, with its ledger data and keys. Sandtable runs such a step only after you approve it by name. See [Plans and approvals](../concepts/plans.md).

## The daemon by itself

`start` is the daemon and `up` in one command. You can run them apart, in two terminals:

```sh
sandtable daemon --root my-net   # runs in the foreground, prints the address, stops on Ctrl-C
sandtable up --root my-net       # in another terminal: the same plan and question as start
```

Only `start` and `check` download the DARs a spec names by URL. With a daemon you start yourself, run `sandtable check my-net` first. See [Seed](../concepts/seed.md#dars).

## Next

- [Concepts](../concepts/spec.md): the spec, units, plans, run intents, and seed.
- [Using the CLI](../cli/guide.md) and the [command reference](../cli/reference.md).
- [Connect an agent (MCP)](../agents/mcp.md) to let Claude Code, Cursor, or another coding agent use your network.
- [Troubleshooting](../reference/troubleshooting.md) if something does not come up.
