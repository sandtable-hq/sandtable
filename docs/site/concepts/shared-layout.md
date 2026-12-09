# The shared layout

A layout decides which processes run your units. Sandtable has one layout, the shared layout, which follows upstream LocalNet's own design. Every Canton node runs in one process, every Splice app runs in another, and every database lives in one Postgres.

| Process | Runs |
| --- | --- |
| `canton` | Every participant, and the SV's sequencer and mediator |
| `splice` | Every Splice app: each validator app, the SV app, and Scan |
| `postgres` | Every node's databases |

Containers are named `st-<network>-<process>`, so two networks can exist on one machine, though only one runs at a time.

## Why it shares processes

A Java process costs 0.7 to 1.1 GB of memory however little it does. With one process per component, each validator costs about 2.4 GB, so a laptop holds one. In shared processes, an added validator costs 0.2 to 0.35 GB. That covers about 100 MB of heap in the Canton process, almost nothing in the Splice process, and its databases. A network of an SV and ten validators used 6.9 GB when measured, and 6.3 GB with smaller database pools.

Every validator is still a real one, with its own participant, validator app, and identity.

## What sharing costs

- **Changing the set of nodes restarts the shared processes.** Adding, parking, bringing back, or removing a validator restarts `canton` and `splice`, so every node is away for one to two minutes. The data is kept, and Postgres never restarts for such a change.
- **Several changes share one restart.** One plan applies every change that has not run with a single restart, however many validators it adds or removes. The plan says how long to expect, which is 90 seconds plus 10 per validator.
- **One bad node could stop all of them.** To guard against that, Sandtable validates a new configuration before it restarts anything, and it rolls back if the processes do not come back.
- **A single node cannot be stopped alone.** Parking leaves a validator out of the configuration, which means a restart. Taking a validator offline instead disconnects its participant and needs no restart. See [Run intent and status](intents.md).

## How a change is applied

Every change to the set of nodes goes through the same steps:

1. Render the new configuration: one block per validator in each process, generated from your spec.
2. Validate it, checking names, party hints, ports, and databases, and applying the rules on the configuration that Compose merges from upstream's files and Sandtable's overlay.
3. Make sure Postgres runs, and create the new nodes' databases in it.
4. Restart the shared processes with the new configuration.
5. Wait, up to a deadline, until every node and every validator app is ready.
6. If they are not ready by then, mount the configuration that last became ready, restart again, and report the change as failed.

The first start has two phases. The SV comes up first, and then the validators join with onboarding secrets that the SV issues. The SV's cold start took about 135 seconds on the reference machine.

## What Sandtable generates

Sandtable leaves upstream's files unmodified. It keeps them in `.sandtable/cache/upstream/`, checked against the stack's checksums, and generates what it adds into the network's state folder:

```text
.sandtable/<network>/
  overlay.yaml          container names, restart policy, ports, mounts, heap sizes. Owner-only
  config/<hash>/        the node configuration: one folder per configuration, named by its hash
  effective.json        the configuration Compose merged, as it ran. Owner-only
  state.json            the network's state: units, port blocks, issued secrets, the last ready configuration
  journal.jsonl         every step of every plan, written before the step starts
```

The configuration lives in a folder named by a hash of its content, and the overlay mounts that folder. A new configuration gives Compose a changed mount path, so Compose recreates the shared processes exactly when the configuration changes, and never otherwise. Sandtable keeps the folder that last became ready, which is the one a rollback mounts.

## Rules that protect your data

- **Every container has the restart policy `"no"`.** Nothing starts by itself when Docker or your machine starts. Sandtable restarts a crashed process itself, a bounded number of times, with a plan you can see.
- **Network and volume definitions never change for a running network.** Compose recreates a volume whose definition changed, and recreating a volume deletes its data.
- **Sandtable never answers a Compose prompt for you**, and it runs Compose with only the variables it sets on purpose.
- **Every container's logs are capped** at three files of 50 MB, with Docker's default log driver, so a network left running for days does not fill your disk. `sandtable logs` and the UI read the newest lines. A network created by an earlier version of Sandtable gets the cap the next time its shared processes start or restart.

## The only layout

The spec accepts only `"layout": "shared"`. You cannot run a node in a Compose project and processes of its own in order to stop, limit, or crash it alone. See [Limitations](../reference/limitations.md).
