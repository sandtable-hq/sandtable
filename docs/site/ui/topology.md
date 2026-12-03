# Topology

The Topology screen answers "which participants host this party, and have they vetted my package?", and shows each synchronizer's members and topology transactions. It only reads from the nodes.

It has four views, each at its own address: **Party hosting** (`/topology/parties`), **Package vetting** (`/topology/vetting`), **Members** (`/topology/members`), and **Transactions** (`/topology/transactions`). The header says where the view was read from, as whom, and when, and **Read again** reads from the nodes now.

## Party hosting

This view lists every party the participants know, with the units whose participant hosts it. You can search by alias or id, or keep the parties hosted on one unit, and selecting a party shows the participants that host it.

Below the list, **Participants** shows each unit with a participant and how reading it went: `read`, `unreachable`, `unauthorized`, `failed`, or `not running` with the unit's status.

- A unit that could not be read is listed as unknown for every party. The view says "No unit of this network hosts it" only when every unit was read.
- A parked unit is not asked, so its hosting is unknown.
- Aliases and operator parties are listed even when no node answers, with their hosting unknown.

## Package vetting

Packages are the rows and participants the columns, and each cell says whether that participant has vetted that package. You can filter packages by name or id. Each row also says which units' package stores hold the package, which shows where its DAR was uploaded.

Any participant reports the vetting of every participant on its synchronizers, so Sandtable reads it from one participant and checks it against a second. The view says which two it used.

| Cell | Means |
| --- | --- |
| vetted | The source has a vetting record for that participant, and it lists the package |
| not vetted | The record was read, and does not list the package |
| unknown | No participant gave its vetting, the participant's id is not known, the source has no record for it, or the source and the check disagree. The reason is shown |

A disagreement is usually a topology change that has reached one participant but not yet the other, and the view also lists disagreements on their own.

## Members

The members come from the Admin API of every running node: each participant, and the SV's sequencer and mediator. For each synchronizer, it lists the sequencers, the mediators, and the participants with their feature flags, each with when it was added and which nodes list it. A member that some nodes do not list yet is still propagating.

**Nodes read** shows each node whose Admin API was asked, and how it went.

## Transactions

This view lists every topology transaction in every store the nodes hold, newest first. Each row shows when the transaction became valid, its mapping kind, serial, and operation, what it says in words, and which nodes hold it. You can filter by store, mapping kind, a unit it names, or text.

**Synchronizer parameters** rows are summarized by their traffic settings: the free allowance and the time it refills over, the scaling factor, the base event cost, whether confirmation responses are free, and whether limits are enforced.

The view treats a synchronizer's store as one store, however many nodes hold it. For each row, it says which nodes hold the row, which read the store but do not hold it, and which could not be read. Because Sandtable reads every validator as well as the SV, you can see a change propagating.

> **Note** The Admin API has no auth in any layout, and can be reached only from this machine. The view's header says so too.

## The app filter

With the [app filter](opening.md#filtering-by-app) on, **Party hosting** lists the parties the selected apps' specs declare and those hosted on their validators, and shows the reads of their validators only. **Package vetting** shows their validators' participants as columns, and the packages uploaded to them. **Members** and **Transactions** describe the whole synchronizer and stay unfiltered.

## Unknown is not missing

Every view shows a failed read as unknown, with its reason, and never as "not hosted", "not vetted", or "missing". A node that was not read is listed separately, and the view says "on all" only when every node that holds a store holds the row.

## From the command line

| View | Command |
| --- | --- |
| Party hosting | `sandtable parties [--unit <id>] [--party <text>] [--refresh]` |
| Package vetting | `sandtable vetting [--package <text>] [--refresh]` |
| Members | `sandtable topology members [--synchronizer <id>]` |
| Transactions | `sandtable topology transactions [--store <key>] [--mapping <kind>] [--unit <id>] [--text <text>] [--limit <n>]` |
| Read again | `--refresh` on `parties` and `vetting`; `sandtable topology admin refresh` for the Admin API views |

The Ledger API views answer from a read at most five seconds old, and the Admin API views from one at most ten seconds old. `--refresh` reads from the nodes now.
