# @sandtable/cli

`sandtable`: a thin client over the daemon's control API (PLAN.md sections 7.4 and 10.6). It never changes a network itself. Workstream D.

```
node apps/cli/src/main.ts <command> [arguments] [--root <dir> | --spec <file>] [--json]
```

`--root` names the project directory (default: the current directory). `--spec` names the spec file when it is not `sandtable.json`; its folder is then the project directory.

It finds the daemon for the project's network through `.sandtable/<network>/daemon.json`, which the daemon writes owner-only with its port and session token, and sends the token as `Authorization: Bearer <token>`. When no daemon runs, it says how to start one.

## Commands

| Command | Does |
| --- | --- |
| `start [folder] [--yes] [--approve-destructive]` | Runs without a daemon to call first, for a project folder on this machine, or its spec file (`src/start.ts`). Checks the project as `check` does, which puts the DARs the spec names by URL in the Sandtable home's cache and the project's `.sandtable/_downloads/`, each checked against its sha256 (`@sandtable/home` `ensureDownloads`); with a problem it starts nothing and exits 1. Starts the daemon for the folder as a child process (`startDaemon`, which runs `@sandtable/install`'s `daemonMain` with the same Node) and stays in the foreground, prints Sandtable's address with `#token=` as soon as the daemon answers, and brings the network up as `up` does, asking `Approve and run these steps? [y/N]` or taking `--yes`. Then it says that Sandtable runs until Ctrl-C and that the network's containers keep running. Ctrl-C stops the daemon and then prints which units of the network keep running, read from `GET /api/network` before it stops. Declining approves nothing and keeps Sandtable running. A daemon that already runs for the network is used as it is, and left running when `start` ends |
| `check [folder]` | Needs no daemon. The spec is valid, every DAR it names exists (a DAR named by URL is downloaded and checked against its sha256 first), and every DAR has the sha256 its entry gives. Prints every problem with its path, and exits 1 when there is one, 0 when there is none |
| `list [--json]` | Needs no daemon. Every Sandtable network on this machine, found by label through `packages/runtime` (`src/networks.ts`): status, volume sizes, folder, and why one is orphaned (its folder or state gone, another network recorded there, or no spec in the folder, under any file name, that names it). Projects whose containers carry no Sandtable label are left out; volumes no container claims are listed with their owner unknown |
| `destroy [folder] [--yes]`, `destroy --orphaned [--yes]` | A folder's network deleted through its daemon's `POST /api/network/destroy` plan, after the person types the network's name; a daemon is started for as long as it takes when none runs, and then `.sandtable/<network>/` is removed. With `--orphaned`, no daemon: what Docker holds of orphaned networks, deleted with `removeDiscovered` after the person types "delete", and Docker is asked again afterwards. An orphan whose project also holds a container without a Sandtable label is left alone |
| `version`, `--version` | Needs no daemon. Prints the version of Sandtable alone, such as `0.2.0`, from the root `package.json`: the repository's in a checkout, the package's when installed |
| `daemon [--root <folder>] [--spec <file>] [--port <port>] [--dev-origin <origin>] [--offline] [--frozen]` | Runs the daemon for a project in the foreground (`runDaemon`, with `daemonMain` and the same Node), with every flag passed through. Ctrl-C reaches it, and it stops itself |
| `mcp [--docs-only] [--root <folder>] [--network <name>] [--spec <file>]` | Runs the MCP server (`runMcp`, with `mcpMain` and the same Node) on this process's standard input and output, with every flag passed through, and prints nothing, since standard output is the MCP client's. An MCP client starts it: `sandtable mcp --docs-only` is the setup for learning Sandtable with an agent, with no network |
| `status` | Hosts and units with their observed status, departed units, memory |
| `plan` | A plan from `sandtable.json` as it is on disk. Safe steps start; the rest wait |
| `plans` | Plans, newest first |
| `approve <id> [steps...]` | Prints what the steps interrupt or lose, then approves them for the plan's spec revision. Without steps, the disruptive steps that wait; a plan with steps that delete data, or uncertain steps, is approved only by naming them (the command to do so is printed) or with `--approve-destructive`. `--wait` follows the plan |
| `decide <id> <step> <decision>` | For a step that ended uncertain: `rerun` it, `mark-done` after you checked its effect is there, or `reset` its unit's seed records and cancel the plan |
| `cancel [id]` | Cancels a plan, by default the open one |
| `logs <id> [--tail n]` | A unit's lines from the hosts it runs in |
| `env [--format json\|dotenv\|shell] [--template <file>] [--out <file>]` | The connection contract: each unit's endpoints, party ids by alias, seeded users, and admin token. As JSON (the default), a dotenv file of `SANDTABLE_*` variables, or shell `export` lines, all from the model's formatters. `--template` fills in a file of your own instead (model `env-template.ts`), minting each `{{ token <unit> <user> }}` it asks for through `POST /api/tokens` after the whole template is checked; a problem is reported with its line. `--out` writes the result atomically, readable by you only, instead of printing it |
| `token <user> --on <unit>` | A Ledger API token for a user on a unit, from `POST /api/tokens`. Prints only the token, so `TOKEN=$(sandtable token alice-app --on bank-a)` works; `--json` prints the audience too |
| `up` | Sets every unit's run intent to running, prints the plan and what it interrupts or loses, asks before approving it, and follows it. Without a terminal to ask at, `--yes` approves. Steps that delete data, such as removing a unit that left the spec, are approved only with `--approve-destructive`; otherwise nothing is approved, it prints how to approve them, and exits 3 |
| `down` | Sets every unit's run intent to stopped, prints what it interrupts, asks (or takes `--yes`), approves, and follows. Data is kept |

`--json` prints what the daemon answered. Exit codes: 0 done, 1 failed, 2 usage, 3 a plan waits for an approval the command did not give.

## The command table

`start`, `daemon`, `mcp`, `check`, `docs`, and `version` are `LOCAL_COMMANDS`, in `src/commands.ts` and `src/start.ts`: they run before any daemon is found, `start` and `check` read the folder they are given rather than `--root`, and no feature may take their names. A local command lists its own flags, which the command reference shows. `version`, and `--version` as the first word, prints `CliIo.version`, which `main.ts` reads from the root `package.json` through `versionOf` in `packages/install`: the repository's in a checkout, the package's when installed. `CliIo.home` is the Sandtable home, which `main.ts` sets from `SANDTABLE_HOME` or `~/Sandtable`: the cache of DARs named by URL. Without it, a spec that names one cannot be checked or started, which is how tests keep away from the person's home. Every other command is a `CliCommand` (model `modules.ts`): a name, a summary, a route, and arguments. The core's are in `src/commands.ts`. A feature lists its own as `cliCommands` in `features/<name>/shared/index.ts`; `discoverCliCommands` finds them and `buildTable` adds them after the core's, refusing a taken name or a route outside `/api/<feature>`. `sandtable help` lists both.

The core's commands have runners that print for people. A feature's command is run by `callRoute`: positional words fill its arguments in order, a `variadic` last argument takes every remaining word (into a JSON list in the body, or the query string once each), `--<name> <value>` names one, path arguments fill the path, query arguments the query string, and body arguments a JSON body. The answer is printed as JSON. So every route a feature adds is reachable from the command line without the CLI knowing the feature.

Each argument is read by its `kind` (model `CLI_ARGUMENT_KINDS`):

| Kind | Read as |
| --- | --- |
| `string` | The text as given |
| `boolean` | A flag: `--name` alone is true; `--name=false`, or `--name false`, is false. A positional word must be `true` or `false`. In the query string, `true` or `false` |
| `list` | Split at commas, empty items dropped: a JSON list in the body, one query parameter each |
| `json` | Parsed as JSON; text that is not JSON is a usage error (exit 2) |
| `file` | A path made absolute against the current directory, so the daemon reads the file meant |
| none | A body value is parsed as JSON when it reads as JSON, otherwise the text; a path or query value is the text |

Which flags take no value depends on the command, so the CLI finds the command first and then reads its arguments with the command's boolean arguments known.
