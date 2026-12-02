# Troubleshooting

What to do when something does not work, starting from what you see.

## The CLI cannot find the daemon

```text
no daemon is running for network minimal. Start one with:
  sandtable daemon --root /path/to/my-net
or, with this Node:
  node /path/to/sandtable/apps/daemon/src/main.ts --root /path/to/my-net
```

`sandtable daemon` runs the daemon that comes with the CLI you ran, in the foreground. The second command names the same daemon by its full path: `apps/daemon/src/main.ts` in a checkout, `apps/daemon/src/main.js` in the installed package. The CLI looks for `.sandtable/<network>/daemon.json` in the project directory, which the daemon writes while it runs. Start the daemon for that project, or pass the right `--root`. If the file exists but the daemon does not answer, it stopped without cleaning up: start it again.

## sandtable start starts nothing

```text
/path/to/my-net/sandtable.json cannot be started:
  sandtable.json seed.dars.0.sha256: ./app.dar has sha256 9f2c…, but the spec says 4be1…
Nothing was started.
```

`start` checks the spec, and every DAR it names, before it starts anything, and lists every problem with its path in the spec. Fix them, and run `sandtable check <folder>` to check again without starting anything. A DAR named by URL that cannot be downloaded, or whose download has another sha256, is a problem at its `url` or `sha256`.

When the spec is fine but the daemon does not come up, `start` says `the daemon did not start` with its exit code, or that it did not answer within 120 seconds, and prints the lines the daemon wrote. The daemon's first start downloads the stack's upstream files: see [The daemon cannot fetch upstream files](#the-daemon-cannot-fetch-upstream-files).

## The network still runs after Ctrl-C

That is intended. Ctrl-C stops Sandtable, not the network's containers, and `start` says which units keep running. To stop them, keeping their data, start Sandtable again with `sandtable start <folder>`. When every unit already runs, it has nothing to do; if it offers a plan, answer no. Then run `sandtable down --root <folder>` in another terminal, and press Ctrl-C.

## The daemon mentions a .workbench/ folder

Sandtable was called Canton Workbench before. A project from then keeps its state in `.workbench/`, and its network's containers are named `wb-<network>-*`. Sandtable keeps its state in `.sandtable/` and does not read the old folder, so it neither sees nor manages a network made then. Stop that network with the version that made it before you bring one up here: both would use the same ports.

## The page has no token, or the token is rejected

- **"This page has no session token"**: open the full address the daemon printed, which ends in `#token=…`. A new tab needs it too.
- **"The daemon refused this tab"**, or the sidebar says **Token rejected**: the daemon restarted and has a new token. Open the address it printed this time. To keep one token across restarts, start the daemon with `SANDTABLE_SESSION_TOKEN` set to at least 16 characters.
- **With the web dev server**, the daemon also refuses the dev server's origin unless you started it with `--dev-origin http://127.0.0.1:5173`.

## An agent cannot use Sandtable

The agent reads why from the tool's answer. The common cases, and what to do, are in [Connect an agent (MCP)](../agents/mcp.md#when-something-goes-wrong). If the agent's client lists no Sandtable tools at all, check that the client started the server: most clients show a server's errors in their MCP settings.

## The UI shows only an API, or a blank page

The daemon serves the web UI from `apps/web/dist`. Build it with `npm run build -w apps/web`, and rebuild after you pull changes to the UI. The demo says "API only" when the folder is missing.

## A port is taken

- **The demo**: `port 4600 is taken: pass --port 0 for any free port`. Run `npm run demo -- --port 0`.
- **The web dev server** always uses 5173 and fails if it is taken, because the daemon allows exactly that origin. Stop whatever holds the port.
- **The network's ports**: pre-flight refuses a plan when the network's host ports are in use, and names them. Stop the other network or process, or move this network with a different `runtime.portBase` in the spec.

## Pre-flight refuses to start

Before anything starts containers, the daemon checks Docker, Compose, memory, and ports, and the plan fails with the reason:

| The reason | What to do |
| --- | --- |
| Docker does not answer | Start Docker Desktop, or the Docker daemon |
| Docker Compose is not installed, or older than the stack's minimum | Update Docker Desktop, or install the Compose plugin |
| The network needs about N MiB, and Docker has M | Give Docker more memory in Docker Desktop's settings, or stop other containers |
| Host ports in use | See [A port is taken](#a-port-is-taken) |

`sandtable estimate <validators>` shows the estimate before you add validators.

## Docker's disk is full

Before Postgres starts, and before the shared processes restart, Sandtable reads how much space is free inside Docker's own disk. It runs `df` in a throwaway container of the network's Postgres image, which is never pulled and is removed when it ends. With less than 1 GiB free, the step fails with `Docker's disk has N MiB free` and nothing starts. When the image is not on this machine yet, the space cannot be read and nothing is refused.

Docker Desktop keeps images, containers, and volumes in one virtual disk with a size limit. It can be full while your computer still has room, and `docker system df` does not show everything in it. Free space in it, then run the command again:

| Command | What it deletes |
| --- | --- |
| `docker builder prune` | Docker's build cache, for every project on this machine. Later image builds start from scratch |
| `docker image prune` | Untagged images that no container uses |

Or raise the disk limit in Docker Desktop's settings, if your computer has the room. When Postgres stops for any reason, the failed step quotes the last line it wrote, such as `No space left on device`.

## A plan fails while you read it

A plan's safe steps run at once, while it waits for you to approve the disruptive ones. When one of them fails before your answer arrives, `sandtable up` and `sandtable start` say `failed before the approval reached it, so nothing was approved`, then name the step that failed and why. Fix the cause and run the command again.

## The daemon cannot fetch upstream files

On its first start the daemon downloads the stack's pinned files from GitHub into `.sandtable/cache/upstream/`. Without a connection it reports which files are missing and starts anyway: reading status works, applying a change does not. Start it again once you are online. `--offline` only checks the files that are there.

## Admin API views say the protos are missing

The Members and Transactions views, taking a validator offline, and forms from DAR types need the Admin API's `.proto` files, which ship inside the stack's Canton image. The daemon copies them from the local image and never pulls an image for this. After the network's first start has pulled the image, the next Admin API read copies them. Restarting the daemon also does.

## A plan waits

- **`sandtable up` or `approve` exits with code 3.** A step waits for an approval the command did not give, usually because it deletes data. The command prints the one that approves it by name, such as `sandtable approve <plan> <step> <step>`, or run it again with `--approve-destructive`.
- **`stale-revision`.** `sandtable.json` changed after the plan was made, so it cannot be approved. Run `sandtable plan` for a plan of the spec as it is now.
- **A step is uncertain.** It was interrupted where Sandtable cannot check whether it took effect. Decide with `sandtable decide <plan> <step> rerun|mark-done|reset`. See [Uncertain steps](../concepts/plans.md#uncertain-steps).

## A change failed and was rolled back

When the shared processes do not come back after a change, Sandtable restores the configuration that last became ready, restarts again, and reports the change as failed with the reason. Every node keeps its data. Read the logs of the unit that failed:

```sh
sandtable logs <unit> --root my-net
```

A common cause is a validator that cannot start, which stops the whole shared Splice process. The spec's naming rules catch the known causes, such as party hints.

## Nothing runs after a restart of Docker or of the machine

This is intended: every container has the restart policy `"no"`, so a network of several gigabytes does not start at every login. Hosts that should run show as `interrupted`. Start the network again with `sandtable up`.

## A unit is unknown

Unknown means a read failed: Docker or the node did not answer. It never means the unit is gone. The status detail says what failed. Check that Docker runs, then look at the unit's logs.

## Every node is away for a minute or two

That is a restart of the shared processes, which every change to the set of validators needs: adding, parking, bringing back, or removing. Units show `restarting` next to their status meanwhile. Put several changes in one plan to restart once. Taking a validator offline needs no restart.

## A validator taken offline shows "should be offline"

Its node says it is connected to a synchronizer again, which means something connected it after Sandtable disconnected it. Whether a validator app does this by itself is an open question. Choose **Take offline again**, or `sandtable offline <id> --confirm`.

## The demo left a folder behind

Ctrl-C stops the demo and removes its temporary folder. If it was killed another way, the folder stays in your system's temporary directory, named `st-demo-…`. Delete it.
