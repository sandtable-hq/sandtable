# Run intent and status

At any moment, a unit has a run intent, which is what you asked for, and an observed status, which is what Sandtable sees. The intent lives in state rather than in the spec, and it survives restarts of the daemon, of Docker, and of your machine.

## Run intents

| Intent | Means | In the shared layout |
| --- | --- | --- |
| `running` | The unit runs and takes part in the network | It is in the running configuration |
| `stopped` | The unit does not run | A stopped validator is **parked**: left out of the running configuration, with its databases, onboarding secret, and port block kept |
| `offline` | The unit's node runs, but takes no part in the network | Its participant is disconnected from its synchronizers through the Admin API. Nothing restarts and nothing is lost |

How you change them:

| You want | UI | CLI | Costs |
| --- | --- | --- | --- |
| Start everything | none yet | `sandtable up` | `up` prints what its plan interrupts, and asks before it approves |
| Stop everything, keeping data | none yet | `sandtable down` | Disruptive: every node stops. See [Stopping the network](#stopping-the-network) |
| Park a validator | **Park** | `sandtable park <id>` | Disruptive: one restart of the shared processes |
| Bring a parked validator back | **Bring back** | `sandtable resume <id>` | Disruptive: one restart. It returns with the same identity |
| Take a validator offline | **Take offline** | `sandtable offline <id> --confirm` | Safe: no restart. The validator stops seeing and confirming transactions until it is online again |
| Bring it online | **Bring online** | `sandtable online <id>` | Safe: interrupts nothing |

Taking a validator offline runs at once, because every step of its plan is safe. For that reason the UI says what it interrupts before you confirm, and the CLI acts only when you pass `--confirm`. Without the flag, the CLI prints what going offline interrupts.

The SV cannot be parked or taken offline, because every validator connects to its synchronizer.

### Stopping the network

`sandtable down` records every unit's intent as stopped and stops every container of the network that runs: the shared processes, Postgres, and upstream's web UIs. It does so whether or not the network ever became ready, so a first start stopped before its validators joined leaves nothing running.

Stopping goes ahead of a plan in progress. If that plan is starting or restarting the shared processes, `down` waits for that step to finish, because Compose stopped halfway leaves them half recreated, then cancels the plan and stops what runs. Any other change made while the shared processes start is refused as busy, and the plan in progress goes on.

### Offline across restarts

An offline validator stays offline across restarts of the daemon and of the shared processes, because any plan that starts or restarts them disconnects it again afterwards. Bringing it online connects its participant first and records the intent as running only after that. So if the synchronizer does not answer, the validator stays offline and the action is still offered.

Whether a validator's app connects its participant again by itself has not been observed on a live network yet. If it does, the validator reads `running` or `degraded` with the words "should be offline", and Sandtable offers **Take offline again**.

## Observed status

Sandtable derives status from Docker and from the nodes each time it is asked for, and never stores it as truth.

| Status | Means |
| --- | --- |
| `absent` | In the spec, but nothing is created yet |
| `creating`, `joining`, `removing` | An operation is creating, onboarding, or removing it |
| `running` | Up, and its probes pass |
| `degraded` | Up, and a probe fails. The status detail says which |
| `stopped` | Not running, as its intent says. Shown as "parked" for a parked validator, "offline" for one taken offline, and "the network is stopped" for every other unit of a stopped network, the SV included |
| `interrupted` | A host is not running, but should be: a crash, an out-of-memory kill, or a Docker restart |
| `failed` | An operation step failed, and needs a retry or a decision |
| `orphaned` | Exists, but is no longer in the spec. It keeps running until its removal is approved |
| `stray` | A host runs, but its intent is stopped. Something other than Sandtable started it. The next plan, such as another `sandtable down`, offers to stop it |
| `departed` | Removed. Its license and party hostings remain on the synchronizer |
| `unknown` | Docker or the node could not be read |

Units share processes in the shared layout, so `interrupted` and `stray` describe the hosts. A unit whose hosts are interrupted reads `stopped`, with a detail saying that its hosts are not running although the unit should be running. A stray host is never stopped without a plan: every plan made while the network is stopped, from `sandtable down` or from the spec, includes the step that stops it, and that step waits for your approval like any stop.

While the shared processes restart for a plan, a unit keeps its status and shows the activity `restarting` next to it, for the minute or two it is away.

> **Note** Sandtable keeps unknown and absent apart. A read that fails is shown as unknown, and never as missing, empty, or zero, on every screen, command, and route of Sandtable.

## After a Docker or machine restart

Every container has the restart policy `"no"`, so nothing starts by itself. Hosts that should be running show as `interrupted`. To start the network again, run `sandtable up` or plan from the Network screen.

If a host crashed while the network should be running, rather than being stopped from outside, Sandtable restarts it, a bounded number of times, with a plan you can see.
