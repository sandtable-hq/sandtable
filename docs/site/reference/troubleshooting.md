# Troubleshooting

This page explains what to do when something does not work, starting from what you see.

## The CLI cannot find the daemon

```text
no daemon is running for network minimal. Start one with:
  sandtable daemon --root /path/to/my-net
or, with this Node:
  node /path/to/sandtable/apps/daemon/src/main.ts --root /path/to/my-net
```

`sandtable daemon` runs the daemon that comes with the CLI you ran, in the foreground. The second command names the same daemon by its full path, which is `apps/daemon/src/main.ts` in a checkout and `apps/daemon/src/main.js` in the installed package. The CLI looks in the project directory for `.sandtable/<network>/daemon.json`, a file the daemon writes while it runs. Start the daemon for that project, or pass the right `--root`. If the file exists but the daemon does not answer, the daemon stopped without cleaning up, so start it again.

## sandtable start starts nothing

```text
/path/to/my-net/sandtable.json cannot be started:
  sandtable.json seed.dars.0.sha256: ./app.dar has sha256 9f2c…, but the spec says 4be1…
Nothing was started.
```

Before it starts anything, `start` checks the spec and every DAR it names, and it lists every problem with its path in the spec. Fix the problems, then run `sandtable check <folder>` to check again without starting anything. If a DAR named by URL cannot be downloaded, or its download has another sha256, the problem is reported at its `url` or `sha256`.

If the spec is fine but the daemon does not come up, `start` says `the daemon did not start` with its exit code, or says that the daemon did not answer within 120 seconds. Either way, it prints the lines the daemon wrote. The daemon's first start downloads the stack's upstream files. See [The daemon cannot fetch upstream files](#the-daemon-cannot-fetch-upstream-files).

## The network still runs after Ctrl-C

This is intended. Ctrl-C stops Sandtable but leaves the network's containers running, and `start` says which units keep running. To stop them and keep their data, start Sandtable again with `sandtable start <folder>`. If every unit is already running, it has nothing to do, and if it offers a plan, answer no. Then run `sandtable down --root <folder>` in another terminal, and press Ctrl-C.

## A shared process shows as stray

`sandtable status` lists `postgres`, `canton`, or `splice` as `stray` when its container runs although the network is stopped: something other than Sandtable started it. Run `sandtable down --root <folder>`. While the network is stopped, every plan includes the step that stops whatever of it runs, and `down` approves that step. When nothing of the network runs, `down` says there is nothing to do.

## A change is refused while the network starts

While a plan starts or restarts the shared processes, a new change is refused as busy, so that Compose is never stopped halfway. Wait for that step to finish, or cancel the plan. `sandtable down` does not need to wait: it waits for the step itself, then cancels the plan and stops the network.

## The daemon mentions a .workbench/ folder

Sandtable used to be called Canton Workbench. A project from that time keeps its state in `.workbench/`, and its network's containers are named `wb-<network>-*`. Sandtable keeps its state in `.sandtable/` and does not read the old folder, so it does not see or manage a network made back then. Before you bring a network up here, stop the old one with the version that made it, because both would use the same ports.

## The page has no token, or the token is rejected

- **"This page has no session token"**: open the full address the daemon printed, which ends in `#token=…`. A new tab needs the full address too.
- **"The daemon refused this tab"**, or the sidebar says **Token rejected**: the daemon restarted and has a new token, so open the address it printed this time. To keep one token across restarts, start the daemon with `SANDTABLE_SESSION_TOKEN` set to at least 16 characters.
- **With the web dev server**, the daemon also refuses the dev server's origin unless you started it with `--dev-origin http://127.0.0.1:5173`.

## An agent cannot use Sandtable

The agent can read the reason in the tool's answer. [Connect an agent (MCP)](../agents/mcp.md#when-something-goes-wrong) lists the common cases and what to do about each. If the agent's client lists no Sandtable tools at all, check that the client started the server. Most clients show a server's errors in their MCP settings.

## The UI shows only an API, or a blank page

The daemon serves the web UI from `apps/web/dist`. Build it with `npm run build -w apps/web`, and rebuild after you pull changes to the UI. The demo says "API only" when the folder is missing.

## A port is taken

- **The demo**: `port 4600 is taken: pass --port 0 for any free port`. Run `npm run demo -- --port 0`.
- **The web dev server** always uses 5173 and fails if it is taken, because the daemon allows exactly that origin. Stop whatever holds the port.
- **The network's ports**: pre-flight refuses a plan when the network's host ports are in use, and names them. Stop the other network or process, or move this network with a different `runtime.portBase` in the spec.

## Pre-flight refuses to start

Before anything starts containers, the daemon checks Docker, Compose, memory, and ports. If a check fails, the plan fails and gives the reason:

| The reason | What to do |
| --- | --- |
| Docker does not answer | Start Docker Desktop, or the Docker daemon |
| Docker Compose is not installed, or older than the stack's minimum | Update Docker Desktop, or install the Compose plugin |
| The network needs about N MiB, and Docker has M | Give Docker more memory in Docker Desktop's settings, or stop other containers |
| Host ports in use | See [A port is taken](#a-port-is-taken) |

`sandtable estimate <validators>` shows the estimate before you add validators.

## Docker's disk is full

Before Postgres starts, and before the shared processes restart, Sandtable reads how much space is free inside Docker's own disk. It runs `df` in a throwaway container of the network's Postgres image, which it never pulls, and removes the container when `df` ends. If less than 1 GiB is free, the step fails with `Docker's disk has N MiB free` and nothing starts. If the image is not on this machine yet, the free space cannot be read, so nothing is refused.

Docker Desktop keeps images, containers, and volumes in one virtual disk with a size limit. That disk can be full while your computer still has room, and `docker system df` does not show everything in it. Free some space in it, then run the command again. Networks you no longer need are usually the most to gain: `sandtable list` shows each one with the size of its volumes. See [Removing networks](../cli/guide.md#removing-networks).

| Command | What it deletes |
| --- | --- |
| `sandtable destroy <folder>` | A network you no longer need: its containers and volumes, with every node's ledger data. Its spec stays |
| `sandtable destroy --orphaned` | What is left of networks whose folder is gone |
| `docker builder prune` | Docker's build cache, for every project on this machine. Later image builds start from scratch |
| `docker image prune` | Untagged images that no container uses |

You can also raise the disk limit in Docker Desktop's settings, if your computer has the room. Whenever Postgres stops, for any reason, the failed step quotes the last line Postgres wrote, such as `No space left on device`.

## A plan fails while you read it

A plan's safe steps run at once, while the plan waits for you to approve the disruptive ones. If one of the safe steps fails before your answer arrives, `sandtable up` and `sandtable start` say `failed before the approval reached it, so nothing was approved`. They then name the step that failed and why. Fix the cause and run the command again.

## The daemon cannot fetch upstream files

On its first start, the daemon downloads the stack's pinned files from GitHub into `.sandtable/cache/upstream/`. Without a connection, it reports which files are missing and starts anyway. In that state you can read status but cannot apply a change, so start the daemon again once you are online. `--offline` checks only the files that are already there.

## Admin API views say the protos are missing

The Members and Transactions views, taking a validator offline, and forms from DAR types need the Admin API's `.proto` files, which ship inside the stack's Canton image. The daemon copies them from the local image and never pulls an image to get them. Once the network's first start has pulled the image, the next Admin API read copies the protos, and so does restarting the daemon.

## A plan waits

- **`sandtable up` or `approve` exits with code 3.** A step is waiting for an approval the command did not give, usually because the step deletes data. The command prints another command that approves the step by name, such as `sandtable approve <plan> <step> <step>`. You can also run it again with `--approve-destructive`.
- **`stale-revision`.** `sandtable.json` changed after the plan was made, so the plan cannot be approved. Run `sandtable plan` to get a plan for the spec as it is now.
- **A step is uncertain.** The step was interrupted at a point where Sandtable cannot check whether it took effect. Decide what to do with `sandtable decide <plan> <step> rerun|mark-done|reset`. See [Uncertain steps](../concepts/plans.md#uncertain-steps).

## A change failed and was rolled back

If the shared processes do not come back after a change, Sandtable restores the configuration that last became ready, restarts again, and reports the change as failed, with the reason. Every node keeps its data. To see what went wrong, read the logs of the unit that failed:

```sh
sandtable logs <unit> --root my-net
```

A common cause is a validator that cannot start, which stops the whole shared Splice process. The spec's naming rules catch the known causes, such as party hints.

## Nothing runs after a restart of Docker or of the machine

This is intended. Every container has the restart policy `"no"`, so a network of several gigabytes does not start at every login. Hosts that should be running show as `interrupted`, and `sandtable up` starts the network again.

## A unit is unknown

Unknown means a read failed because Docker or the node did not answer, and it never means the unit is gone. The status detail says what failed. Check that Docker is running, then look at the unit's logs.

## Every node is away for a minute or two

This is a restart of the shared processes, which every change to the set of validators needs, whether you add, park, bring back, or remove one. Meanwhile, units show `restarting` next to their status. To restart once for several changes, put them in one plan. Taking a validator offline needs no restart.

## A validator taken offline shows "should be offline"

The validator's node says it is connected to a synchronizer again, which means something connected it after Sandtable disconnected it. Whether a validator app does this by itself is an open question. Choose **Take offline again**, or run `sandtable offline <id> --confirm`.

## The demo left a folder behind

Ctrl-C stops the demo and removes its temporary folder. If the demo was killed another way, the folder stays in your system's temporary directory under the name `st-demo-…`, and you need to delete it yourself.
