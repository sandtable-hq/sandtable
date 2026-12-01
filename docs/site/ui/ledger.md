# Ledger

The Ledger screen shows what each validator's participant holds: its updates, a party's view of them, transaction trees, active contracts, and, for a transaction, what every participant holds of it. You run a workflow and see how each validator and each party sees it.

It has four tabs: **Overview**, **Updates**, **Active contracts**, and **Privacy**.

## Overview

One update collector per participant unit, the SV and every validator, in a table: its state, the offset it has read up to, how many updates it has indexed and from which offset, the record time its node has reached, and why the state is what it is. Pick a unit to see its updates and active contracts.

A collector reads its unit's updates as `st-reader`, Sandtable's user that reads as any party. Its state is one of:

| State | When |
| --- | --- |
| `idle` | The unit does not exist yet, or is being created or joined |
| `connecting` | Reading where the node's history starts, and the first page |
| `catching-up` | Pages come back full: the newest updates are not indexed yet |
| `live` | At the node's ledger end |
| `lagging` | At the ledger end, but the node's record time is more than 90 seconds behind the newest another unit has reached |
| `paused` | The unit is stopped, or the network is |
| `offline` | The node cannot be reached, or the shared processes are restarting |
| `unauthorized` | The node refuses `st-reader` |
| `pruned-gap` | The node pruned offsets before Sandtable read them |
| `error` | Any other failure |

A failed read changes the state and keeps everything already read. It never empties the list.

## Updates

`/ledger/units/<unit>` lists the unit's updates, newest first: offset, record time, kind, update id, templates, witnesses, and command id. **Older** pages back; history older than the index holds is read from the node, and the list says so.

Above it, a bar has one button per participant unit, with its collector's state, and a view picker: **The whole validator**, or one party. A party's view is what the node returns with that party's filter, not something Sandtable works out.

Open an update for its events as a tree, children under the exercise that caused them, with witnesses, arguments, and results as JSON. **Ask every unit** asks every other participant for the same update id. The update id is the same on every participant; offsets are not.

## Active contracts

`/ledger/units/<unit>/contracts` lists the unit's active contracts at a stated offset. Without one, it reads at the ledger end and says which offset that was. Page through with the same offset, filter the page, and open a contract for its arguments.

## Privacy

For each transaction, one cell per participant unit, decided from what each node answers when asked:

| Cell | Means |
| --- | --- |
| sees | The node returned the transaction. The cell lists its events and the hosted parties that witnessed them, and links to the update on that unit |
| no events | The node has reached the transaction's record time on its synchronizer and holds no update with this id |
| not linked then | The transaction is older than the participant's first update on that synchronizer: it connected later |
| unknown | Anything else: parked or not running, unreachable, too slow to answer, refusing the reader user, not caught up, pruned, or another error. The reason is shown |

> **Note** "No events" is not "nothing reached it". It means the participant holds no ledger events of the transaction for the parties it hosts. A participant whose party only fetched a contract receives that part of the transaction, confirms it, and pays traffic for it, yet has no event to show.

Reach it by picking updates in an update list, across pages, and choosing **Privacy view of … picked**; from the **Privacy view** button of a transaction tree; or from its tab, where you add update ids by hand. It compares up to 12 transactions. Every cell can show how it was decided.

## From the command line

| Screen | Command |
| --- | --- |
| Overview | `sandtable ledger collectors` |
| Updates | `sandtable updates <unit> [--party <alias or id>] [--before <offset>] [--limit <n>]` |
| An update | `sandtable tx <updateId> [--unit <unit>] [--party <alias or id>]` |
| Active contracts | `sandtable acs <unit> [--party] [--offset] [--pageSize] [--pageToken]` |
| Privacy | `sandtable privacy <updateId>` |
| A unit's parties | `sandtable ledger parties <unit>` |

## Limits

- The index is in memory. After the daemon restarts, collectors read the history again from the nodes.
- The index keeps up to 20,000 updates or 16 MB per unit instance, and drops the oldest past that. Older history is read from the node.
- Traffic cost per transaction is shown when the node reports it. Nothing adds it up yet: that is milestone M5.
