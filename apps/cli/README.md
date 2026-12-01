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
| `open [folder \| git URL \| spec URL \| hello] [--into <folder>] [--update] [--yes]` | Runs without a daemon to call first. Gets the example's folder with `@sandtable/home` (`fetchExample`): a folder in place, a git URL cloned with the person's git into the Sandtable home (`~/Sandtable/examples/<name>`, or `SANDTABLE_HOME`, or `--into`), a spec URL downloaded there, or `hello`, when no folder of that name is in the current directory, copied there from the examples that ship with Sandtable (`CliIo.bundled`) and used as it is the next time; `--update` pulls a clone fast-forward only, or downloads the spec again. Says what it does before git runs. Downloads the files the spec names by URL, each checked against its sha256 (`ensureDownloads`), then checks the example as `check` does, records it in the recent list, starts the daemon for the folder as a child process (`startDaemon`, which runs `@sandtable/install`'s `daemonMain` with the same Node) and stays in the foreground, prints the apps feature's review (`GET /api/apps/review`), asks or takes `--yes`, approves (`POST /api/apps/approve`), brings the network up as `up` does, and prints Sandtable's address and each app's (`GET /api/apps`). Ctrl-C stops the daemon. A daemon that already runs for the network is used and left running. Declining stops the daemon and exits 3 |
| `new <folder>` | Needs no daemon. Copies the template that ships with Sandtable (`CliIo.bundled`) into a folder that does not exist or is empty, with `@sandtable/home` `copyExampleFiles`, and sets the spec's `name` to the folder's when that is a network name, changing nothing else of the file (`nameNetwork`). Prints what to run next |
| `examples [--json]` | Needs no daemon. The recent list from the Sandtable home: each example's network, when, the command that opens it, and where it came from. `open` without an argument shows it and, at a terminal, asks which one to open |
| `check [folder]` | Needs no daemon. The spec is valid, every file it names exists (DARs, UI folders with `index.html`, the guide; a file named by URL is downloaded and checked against its sha256 first), every DAR has the sha256 its entry gives, and every app's users are seeded on its units. Prints every problem with its path; exits 0 when there is none. Then runs each feature's `exampleChecks` (model `ExampleCheck`), such as the apps feature's check of the guide's links, and prints what they find as warnings, which do not change the exit code |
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

`open`, `check`, `examples`, and `new` are `LOCAL_COMMANDS`, in `src/commands.ts`, `src/open.ts`, and `src/new.ts`: they run before any daemon is found, read the folder or URL they are given, and no feature may take their names. A local command lists its own flags, which the command reference shows. `CliIo.home` is the Sandtable home, which `main.ts` sets from `SANDTABLE_HOME` or `~/Sandtable`; without it, `open` takes folders only and records nothing, which is how tests keep away from the person's home. `CliIo.bundled` is where the examples that ship with Sandtable are, which `main.ts` takes from `@sandtable/install`: the repository's `examples/`, or the installed package's. Every other command is a `CliCommand` (model `modules.ts`): a name, a summary, a route, and arguments. The core's are in `src/commands.ts`. A feature lists its own as `cliCommands` in `features/<name>/shared/index.ts`, and the checks `check` runs as `exampleChecks`; `discoverCliCommands` finds both and `buildTable` adds them after the core's, refusing a taken name or a route outside `/api/<feature>`. `sandtable help` lists both.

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
