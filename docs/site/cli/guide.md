# Using the CLI

`sandtable` is a thin client of the daemon. It finds the daemon for your project, calls its HTTP API, and prints the answer. It never changes a network by itself, so everything it does, the UI can do too, and the other way round.

```sh
npx sandtable <command> [arguments] [--root <dir> | --spec <file>] [--json]
```

`npx sandtable` runs the published package without installing it, or the one installed in your project with `npm install sandtable`. From a checkout of the repository, it runs `apps/cli/src/main.ts`. Both behave the same; see [Install](../start/install.md). `npx sandtable help` lists every command. The [command reference](reference.md) has each one with its arguments.

Four commands need no daemon to call first. They take a folder or URL as their argument, not `--root`:

- `sandtable open <folder | git URL | spec URL | hello>` gets an example's folder, clones or downloads it into your Sandtable home when it is a URL, starts Sandtable for it, and stays in the foreground. `--into <folder>` clones or downloads elsewhere, and `--update` fetches what is new. See [Open an example](../apps/open.md).
- `sandtable check [folder]` checks an example without starting anything.
- `sandtable examples` lists the examples you opened.
- `sandtable new <folder>` starts an example of your own from the template.

## Start with the examples that ship with Sandtable

Sandtable carries two examples, in the package and in the repository's `examples/` folder. Neither is changed when you use it: each is copied first.

```sh
npx sandtable open hello        # the hello example: two validators, a Daml model, an app, and a guide
npx sandtable new my-example    # an example of your own, from the template
```

`open hello` copies the hello example into your Sandtable home, `~/Sandtable/examples/hello` (or `SANDTABLE_HOME`), says so before it copies, and opens the copy as it opens any folder: it shows what the example brings, asks before approving it, and brings the network up. The next `open hello` uses your copy as it is, changes included. To start again from the one that ships with Sandtable, copy it elsewhere with `--into <folder>`. A folder named `hello` in the directory you run it in is what you mean instead, and is opened where it is.

`new <folder>` copies the template into a folder that does not exist yet, or an empty one: a spec with an SV, two validators, two parties and their users, a Daml model and its built DAR, a static UI with the client module, and a guide. The network is named after the folder when the folder's name is a network name (1 to 16 lowercase letters, digits, or hyphens, starting with a letter); otherwise it keeps the template's name, `my-example`, and says so. Then:

```sh
npx sandtable check my-example  # checks it, without starting anything
npx sandtable open my-example   # shows what it brings, asks, and brings the network up
```

The folder's `README.md` says how to make it yours: the model, the UI, the guide, and publishing it. See [Write an example](../apps/write.md).

## Finding the daemon

- `--root <dir>` names the project directory, whose `sandtable.json` is the spec. Without it, the current directory.
- `--spec <file>` names the spec file when it is not called `sandtable.json`. Its folder is the project directory.

The CLI reads the network's name from the spec, then the daemon's port and token from `.sandtable/<network>/daemon.json`, which the daemon writes when it starts, readable by you only, and removes when it stops. When no daemon runs, the CLI says how to start one.

## Commands

The core's commands come with the CLI and print for people. Each feature adds its own, and those print the daemon's answer as JSON.

| Group | Commands |
| --- | --- |
| The network and its plans | `status`, `plan`, `plans`, `approve`, `decide`, `cancel`, `up`, `down`, `logs` |
| Examples and the daemon | `open`, `check`, `examples`, `new`: see [Open an example](../apps/open.md) and [above](#start-with-the-examples-that-ship-with-sandtable). `daemon` runs the daemon for a project in the foreground, with the daemon's own flags |
| Your application | `env`, `token`: see [Connect your app](../apps/connect.md) |
| Network changes | `add`, `park`, `resume`, `offline`, `online`, `remove`, `estimate` |
| Deploy | `deploy dar`, `deploy dars`, `deploy packages`, `party add`, `party list`, `user add`, `user list`, `submit create`, `submit exercise`, `spec add`, `deploy watch`, `deploy watch start`, `deploy watch stop`, `deploy watch build`, `deploy watch bump`: see [Watch](../ui/deploy.md#watch) |
| Ledger | `updates`, `tx`, `acs`, `contract`, `workflow`, `privacy`, `ledger collectors`, `ledger parties`, `ledger types`, `ledger recent` |
| Permissions | `users`, `user create`, `grant`, `revoke`, `user delete`, `can`, `party access`, `user adopt` |
| Topology | `parties`, `vetting`, `topology members`, `topology transactions`, `topology admin refresh` |
| Apps | `apps`, `apps review`: see [Open an example](../apps/open.md) |
| Agents | `agents`, `agents add`, `agents revoke`: see [Agent access and tokens](../agents/access.md) |

## Arguments

A command's arguments can be given in order, or by name as `--<name> <value>`:

```sh
npx sandtable deploy dar ./app.dar bank-a,bank-b
npx sandtable deploy dar ./app.dar --on bank-a,bank-b
```

Each argument is read by its kind, which the command reference lists:

| Kind | Read as |
| --- | --- |
| text | The text as given |
| flag | `--name` alone is true. `--name=false` or `--name false` is false |
| list | Split at commas: `--on bank-a,bank-b` |
| JSON | Parsed as JSON. Text that is not JSON is a usage error |
| file path | Made absolute against the directory you run the command in, so the daemon reads the file you meant |

An argument without a kind is read as JSON when it parses as JSON, and as text otherwise. Quote JSON for your shell:

```sh
npx sandtable submit create --on bank-a --actAs alice --templateId '#app:Main:Iou' --arguments '{"owner": "alice::1220…"}'
```

## Plans from the command line

Commands that change the network make a plan, and the plan's disruptive and destructive steps wait for an approval.

- **`add`, `park`, `resume`, `remove`** write the change into `sandtable.json` and print the plan. Nothing that interrupts runs until you approve it.
- **`plan`** makes a plan from `sandtable.json` as it is on disk, after you edit it by hand. Safe steps start; it prints the command that approves the rest.
- **`approve <plan> [steps...]`** prints what the steps interrupt or lose, then approves them for the plan's spec revision. Without step ids it approves the disruptive steps that wait. A plan with steps that delete data, or with uncertain steps, is approved only by naming them, or with `--approve-destructive`; otherwise it prints the command that names them. `--wait` follows the plan until it finishes.
- **`up`** sets every unit's intent to running, prints the plan and what it interrupts or loses, asks before approving, and follows the plan. `down` does the same to stop every unit, keeping their data.

While it follows a plan, the CLI prints each step as it starts and ends. A step that runs for a while gets a line every 15 seconds, and whenever what it waits for changes, so you can see it move:

```text
  running    apply-1/shared:restart-hosts, 1m 30s so far: starting the shared processes. Compose starts Splice once Canton reports healthy (the nodes are usually back after about 1m 50s)
  running    global:wait-ready, 20s so far: waiting for Scan, the SV's validator app
```

Long steps have deadlines, from one to fifteen minutes, after which they fail and say why, so a plan never waits forever. If a plan fails while you are still reading it, the command says so and names the step that failed, instead of approving it.
- **`offline <id>`** without `--confirm` prints what going offline interrupts and changes nothing. With it, the plan runs at once, since every step is safe.
- **`revoke`** and **`user delete`** without `--confirm true` say what would stop working and change nothing.
- **`decide <plan> <step> rerun|mark-done|reset`** settles a step that ended uncertain. See [Plans and approvals](../concepts/plans.md#uncertain-steps).
- **`cancel [plan]`** cancels a plan, by default the one that is not finished.

## Values for your application

`env` prints what an application needs to reach the network: each unit's endpoints, party ids by alias, seeded users, and admin token. `token` prints a token for one ledger user.

```sh
npx sandtable env --root my-net                                       # the connection contract, as JSON
npx sandtable env --format dotenv --out .env --root my-net            # SANDTABLE_* variables, in a file readable by you only
eval "$(npx sandtable env --format shell --root my-net)"              # the same, as export lines
npx sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
TOKEN=$(npx sandtable token alice-app --on bank-a --root my-net)
```

A template is any file with placeholders such as `{{ units.bank-a.endpoints.json-api }}` or `{{ token bank-a alice-app }}`. [Connect your app](../apps/connect.md) lists them, with the variable names and how tokens work.

## Flags

| Flag | Does |
| --- | --- |
| `--root <dir>` | The project directory with `sandtable.json`. The current directory by default |
| `--spec <file>` | The spec file, when it is not `sandtable.json` |
| `--json` | Prints what the daemon answered, for scripts |
| `--wait`, `--no-wait` | Follow a plan until it finishes. Off by default for `approve`, on for `up` and `down` |
| `--approve-destructive` | For `approve` and `up`: also approve steps that delete data, and uncertain steps |
| `--yes` | For `up` and `down`: approve without asking. Needed when there is no terminal to ask at |

## Exit codes

| Code | Means |
| --- | --- |
| 0 | Done |
| 1 | Failed. The error and its code are printed |
| 2 | Usage: an unknown command, a missing argument, or a value of the wrong kind |
| 3 | A plan waits for an approval this command did not give |

Exit code 3 lets a script tell "waiting for a person" from "failed":

```sh
npx sandtable up --root my-net --yes
if [ $? -eq 3 ]; then echo "a step that deletes data waits to be approved by name"; fi
```

## Errors

When the daemon refuses a request, the CLI prints `error <code>: <message>`, and each problem with its path when the daemon lists them. The codes are in [Routes and events](../api/routes.md#error-codes).
