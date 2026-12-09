# Using the CLI

`sandtable` is a thin client of the daemon. It finds the daemon for your project, calls its HTTP API, and prints the answer. It changes a network only through the daemon, so the UI can do everything the CLI does, and the other way round.

```sh
sandtable <command> [arguments] [--root <dir> | --spec <file>] [--json]
```

A release's npm package installs the `sandtable` command, and in a checkout of the repository it is the alias for `apps/cli/src/main.ts` that [Install](../start/install.md#the-sandtable-command) sets up. Both behave the same. `sandtable help` lists every command, and the [command reference](reference.md) describes each one with its arguments.

## Start Sandtable for a project

Three commands work without a running daemon to call. `start` and `check` take a project's folder, or its spec file, as their argument instead of `--root`:

```sh
sandtable check my-net    # checks the spec and the DARs it names, without starting anything
sandtable start my-net    # starts Sandtable for the folder and brings the network up
sandtable daemon --root my-net   # runs the daemon by itself, with the daemon's own flags
```

- **`check [folder]`** checks that the spec is valid, that every DAR it names exists, and that each DAR has the sha256 its entry gives. A DAR named by URL is downloaded and checked first. The command prints every problem with its path and exits 1 when there is one.
- **`start [folder]`** runs the same checks, then starts the daemon for the folder as a child process and stays in the foreground. As soon as the daemon answers, it prints Sandtable's address with its token. It then brings the network up as `up` does, which means it prints the plan with what it interrupts or loses, asks `Approve and run these steps? [y/N]`, and follows the plan. `--yes` approves without asking, and `--approve-destructive` also approves steps that delete data and uncertain steps. When the plan is done, or you decline it, Sandtable keeps running until you press Ctrl-C. Ctrl-C stops Sandtable but not the network, and `start` then says which units keep running, or which shared processes run when no unit does yet. To stop them too, first run `sandtable down --root <folder>` in another terminal.
- **`daemon`** runs the daemon by itself, in the foreground, for `up` and the other commands to call.
- **`version`**, or `--version`, prints the version of Sandtable you are running, such as `0.2.0`, and nothing else.
- **`list`** and **`destroy`** find and delete networks, with or without a daemon. See [Removing networks](#removing-networks).

If a daemon is already running for the network, `start` uses it as it is and leaves it running when `start` ends. Without a folder, `start` and `check` use the current directory. See [Your first network](../start/first-network.md) for a walk through `start`.

The repository's `samples/hello` is a project to try it on. Run `sandtable start samples/hello` from the repository's root.

## Removing networks

A network leaves containers and volumes in Docker until you delete it, and its Postgres volume, which holds every node's ledger data, grows to hundreds of megabytes. `sandtable down` only stops a network: its data stays, so `sandtable up` brings it back as it was.

`sandtable list` shows every Sandtable network on this machine, as Docker holds it, with no daemon:

```text
NETWORK  STATUS   VOLUMES  FOLDER
dex      stopped  772 MB   /Users/you/canton-dex/sandtable
tokens   running  476 MB   /Users/you/token-example

2 networks, 1.2 GB in volumes.
```

`sandtable destroy <folder>` deletes a folder's network: every container, volume, and Docker network of it, with every node's ledger data, parties, users, and keys, and what Sandtable records of it in `.sandtable/<network>/`. It keeps `sandtable.json`, the lock, and your DARs, so `sandtable start` creates the network again, new and empty. It makes a plan, prints what it deletes, and asks you to type the network's name before it approves the plan, unless you give `--yes`. Without a daemon running for the folder, it starts one for as long as it takes. A daemon that is already running is used, and keeps running with no network.

Deleting only ever touches the network's own Compose project, `st-<network>`, whose volumes and Docker network are named after it, so another tool's resources are out of reach even when it runs the same Splice images. Within the project, Sandtable deletes only with proof that it is this network's: every container must carry the network's instance id, which Sandtable labels it with. If a container carries another network's, or no Sandtable label at all, or if volumes are left with no container to vouch for them, nothing is deleted and the plan says what it found. A destroy that was interrupted after removing the containers records its proof first, so it finishes when it runs again.

A network whose folder no longer has it cannot be destroyed that way, because no daemon can start without its spec and state. `sandtable list` marks it orphaned and says why: its folder or `.sandtable/<network>/` is gone, its folder records another network now, or its folder has no spec that names the network, under any file name. `sandtable destroy --orphaned` lists what Docker holds of each orphaned network, with the size of its volumes, and deletes it once you type `delete`, or with `--yes`. It leaves alone volumes that no container claims, because nothing says whose they are, and any orphan whose project also holds a container that is not Sandtable's. `sandtable list` leaves out Compose projects whose containers carry no Sandtable label, whatever their name.

The images, several gigabytes per Splice version, are shared by every network and by other tools that run Splice, so neither command removes them.

## Finding the daemon

- `--root <dir>` names the project directory, whose `sandtable.json` is the spec. Without it, the CLI uses the current directory.
- `--spec <file>` names the spec file when it is not called `sandtable.json`, and the file's folder is the project directory.

The CLI reads the network's name from the spec, then the daemon's port and token from `.sandtable/<network>/daemon.json`. The daemon writes that file when it starts, readable by you only, and removes it when it stops. When no daemon is running, the CLI says how to start one.

## Commands

The core's commands come with the CLI and print their output for people to read. Each feature adds its own commands, which print the daemon's answer as JSON.

| Group | Commands |
| --- | --- |
| The network and its plans | `status`, `plan`, `plans`, `approve`, `decide`, `cancel`, `up`, `down`, `logs` |
| Starting Sandtable | `start`, `check`, `daemon`: see [above](#start-sandtable-for-a-project) |
| Your application | `env`, `token`: see [Connect your app](../apps/connect.md) |
| Network changes | `add`, `park`, `resume`, `offline`, `online`, `remove`, `estimate` |
| Deploy | `deploy dar`, `deploy dars`, `deploy packages`, `party add`, `party list`, `user add`, `user list`, `submit create`, `submit exercise`, `spec add`, `deploy watch`, `deploy watch start`, `deploy watch stop`, `deploy watch build`, `deploy watch bump`: see [Watch](../ui/deploy.md#watch) |
| Ledger | `updates`, `tx`, `acs`, `contract`, `lineage`, `privacy`, `ledger collectors`, `ledger parties`, `ledger types`, `ledger recent` |
| Permissions | `users`, `user create`, `grant`, `revoke`, `user delete`, `can`, `party access`, `user adopt` |
| Topology | `parties`, `vetting`, `topology members`, `topology transactions`, `topology admin refresh` |
| Wallet | `wallet`: see [Test with a wallet](../apps/wallet.md) |
| Agents | `agents`, `agents add`, `agents revoke`: see [Agent access and tokens](../agents/access.md) |

## Arguments

A command's arguments can be given in order, or by name as `--<name> <value>`:

```sh
sandtable deploy dar ./app.dar bank-a,bank-b
sandtable deploy dar ./app.dar --on bank-a,bank-b
```

The CLI reads each argument according to its kind, which the command reference lists:

| Kind | Read as |
| --- | --- |
| text | The text as given |
| flag | `--name` alone is true. `--name=false` or `--name false` is false |
| list | Split at commas: `--on bank-a,bank-b` |
| JSON | Parsed as JSON. Text that is not JSON is a usage error |
| file path | Made absolute against the directory you run the command in, so the daemon reads the file you meant |

An argument without a kind is read as JSON when it parses as JSON, and as text otherwise. Quote JSON for your shell:

```sh
sandtable submit create --on bank-a --actAs alice --templateId '#app:Main:Iou' --arguments '{"owner": "alice::1220…"}'
```

## Plans from the command line

Commands that change the network make a plan, and the plan's disruptive and destructive steps wait for an approval.

- **`add`, `park`, `resume`, `remove`** write the change into `sandtable.json` and print the plan. A step that interrupts something runs only after you approve it.
- **`plan`** makes a plan from `sandtable.json` as it is on disk, after you edit it by hand. Safe steps start, and `plan` prints the command that approves the rest.
- **`approve <plan> [steps...]`** prints what the steps interrupt or lose, then approves them for the plan's spec revision. Without step ids, it approves the disruptive steps that are waiting. Steps that delete data, and uncertain steps, are approved only when you name them or pass `--approve-destructive`, and otherwise `approve` prints the command that names them. `--wait` follows the plan until it finishes.
- **`up`** sets every unit's intent to running, prints the plan and what it interrupts or loses, asks before approving, and follows the plan. `down` does the same to stop every unit and keeps their data. It stops every container of the network that runs, also after a first start that never became ready, and goes ahead of a plan in progress after a start of the shared processes it is running finishes. A second `down` offers to stop any container that runs again, or says there is nothing to do.

While it follows a plan, the CLI prints each step as it starts and ends. A step that runs for a while gets a line every 15 seconds and another whenever what it waits for changes, so you can see it progress:

```text
  running    apply-1/shared:restart-hosts, 1m 30s so far: starting the shared processes. Compose starts Splice once Canton reports healthy (the nodes are usually back after about 1m 50s)
  running    global:wait-ready, 20s so far: waiting for Scan, the SV's validator app
```

Long steps have deadlines of one to fifteen minutes. A step that passes its deadline fails and says why, so a plan never waits forever. If a plan fails while you are still reading it, the command says so and names the step that failed instead of approving it.
- **`offline <id>`** without `--confirm` prints what going offline interrupts and changes nothing. With `--confirm`, the plan runs at once, since every step is safe.
- **`revoke`** and **`user delete`** without `--confirm` say what would stop working and change nothing.
- **`decide <plan> <step> rerun|mark-done|reset`** settles a step that ended uncertain. See [Plans and approvals](../concepts/plans.md#uncertain-steps).
- **`cancel [plan]`** cancels a plan, by default the one that is not finished.

## Values for your application

`env` prints what an application needs to reach the network. For each unit, it gives the endpoints, party ids by alias, seeded users, and admin token, and for each app, the validators, parties, and users. `--app` keeps one app's part, or the parts of several apps separated by commas, and `token` prints a token for one ledger user.

```sh
sandtable env --root my-net                                       # the connection contract, as JSON
sandtable env --format dotenv --out .env --root my-net            # SANDTABLE_* variables, in a file readable by you only
eval "$(sandtable env --format shell --root my-net)"              # the same, as export lines
sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
sandtable env --app registry --format dotenv --out registry/.env  # one app's validators and parties, for that app's backend
TOKEN=$(sandtable token alice-app --on bank-a --root my-net)
```

A template is any file with placeholders such as `{{ units.bank-a.endpoints.json-api }}` or `{{ token bank-a alice-app }}`. [Connect your app](../apps/connect.md) lists the placeholders, along with the variable names, and explains how tokens work.

`status --app registry` shows the hosts and only that app's validators. The commands that list things take `--app` too and keep what the [app filter](../ui/opening.md#filtering-by-app) keeps on their screen. Those commands are `ledger recent` and `ledger collectors`, `users` and `party access`, `parties` and `vetting`, `deploy dars`, `party list`, and `user list`, and `wallet`. Naming an app the network does not have is an error, and the error lists the network's apps.

## Flags

| Flag | Does |
| --- | --- |
| `--root <dir>` | The project directory with `sandtable.json`. The current directory by default |
| `--spec <file>` | The spec file, when it is not `sandtable.json` |
| `--json` | Prints what the daemon answered, for scripts |
| `--wait`, `--no-wait` | Follow a plan until it finishes. Off by default for `approve`, on for `up` and `down` |
| `--approve-destructive` | For `approve`, `up`, and `start`: also approve steps that delete data, and uncertain steps |
| `--yes` | For `up`, `down`, and `start`: approve without asking. Needed when there is no terminal to ask at |

## Exit codes

| Code | Means |
| --- | --- |
| 0 | Done |
| 1 | Failed. The error and its code are printed |
| 2 | Usage: an unknown command, a missing argument, or a value of the wrong kind |
| 3 | A plan waits for an approval this command did not give |

Exit code 3 lets a script tell "waiting for a person" from "failed":

```sh
sandtable up --root my-net --yes
if [ $? -eq 3 ]; then echo "a step that deletes data waits to be approved by name"; fi
```

## Errors

When the daemon refuses a request, the CLI prints `error <code>: <message>`. If the daemon lists problems, the CLI also prints each one with its path. [Routes and events](../api/routes.md#error-codes) lists the codes.
