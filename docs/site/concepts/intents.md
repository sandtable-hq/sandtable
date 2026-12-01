# Run intent and status

Two things describe a unit at any moment: its run intent, which is what you asked for, and its observed status, which is what Sandtable sees. The intent lives in state, not in the spec, and survives restarts of the daemon, of Docker, and of your machine.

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
| Stop everything, keeping data | none yet | `sandtable down` | Disruptive: every node stops |
| Park a validator | **Park** | `sandtable park <id>` | Disruptive: one restart of the shared processes |
| Bring a parked validator back | **Bring back** | `sandtable resume <id>` | Disruptive: one restart. It returns with the same identity |
| Take a validator offline | **Take offline** | `sandtable offline <id> --confirm` | Safe: no restart. The validator stops seeing and confirming transactions until it is online again |
| Bring it online | **Bring online** | `sandtable online <id>` | Safe: interrupts nothing |

Taking a validator offline runs at once, because every step of its plan is safe. So the UI says what it interrupts before you confirm, and the CLI does nothing without `--confirm`: without it, it prints what going offline interrupts.

The SV cannot be parked or taken offline: every validator connects to its synchronizer.

### Offline across restarts

An offline validator stays offline across restarts of the daemon and of the shared processes: any plan that starts or restarts them disconnects it again afterwards. Bringing it online connects its participant first, and records the intent as running only then, so a synchronizer that does not answer leaves it offline, with the action still offered.

Whether a validator's app connects its participant again by itself has not been observed on a live network yet. If it does, the validator reads `running` or `degraded` with the words "should be offline", and **Take offline again** is offered.

## Observed status

Status is derived from Docker and from the nodes each time it is asked for. It is never stored as truth.

| Status | Means |
| --- | --- |
| `absent` | In the spec, nothing created yet |
| `creating`, `joining`, `removing` | An operation is creating, onboarding, or removing it |
| `running` | Up, and its probes pass |
| `degraded` | Up, and a probe fails. The status detail says which |
| `stopped` | Not running, as its intent says. Shown as "parked" for a parked validator, and "offline" for one taken offline |
| `interrupted` | A host is not running, but should be: a crash, an out-of-memory kill, or a Docker restart |
| `failed` | An operation step failed, and needs a retry or a decision |
| `orphaned` | Exists, but is no longer in the spec. It keeps running until its removal is approved |
| `stray` | A host runs, but its intent is stopped. Something other than Sandtable started it |
| `departed` | Removed. Its license and party hostings remain on the synchronizer |
| `unknown` | Docker or the node could not be read |

Units share processes in the shared layout, so `interrupted` and `stray` describe the hosts: a unit whose hosts are interrupted reads `stopped`, with a detail that says its hosts are not running though it should run.

While the shared processes restart for a plan, a unit keeps its status and shows the activity `restarting` next to it, for the minute or two it is away.

> **Note** Unknown is not absent. A read that fails is shown as unknown, never as missing, empty, or zero. This holds for every screen, command, and route of Sandtable.

## After a Docker or machine restart

Nothing starts by itself: every container has the restart policy `"no"`. Hosts that should run show as `interrupted`. Run `sandtable up`, or plan from the Network screen, to start the network again.

A host that crashed while the network should run, rather than one stopped from outside, is restarted by Sandtable with a plan you can see, a bounded number of times.
