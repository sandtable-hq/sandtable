# Topology

The Topology screen answers "which participants host this party, and have they vetted my package?", and shows each synchronizer's members and topology transactions. Nothing on it changes a node.

It has four views, each at its own address: **Party hosting** (`/topology/parties`), **Package vetting** (`/topology/vetting`), **Members** (`/topology/members`), and **Transactions** (`/topology/transactions`). The header says where the view was read from, as whom, and when. **Read again** reads from the nodes now.

## Party hosting

Every party the participants know, and the units whose participant hosts it. Search by alias or id, or keep the parties hosted on one unit. Select a party for the participants that host it.

Below the list, **Participants** shows each unit with a participant and how reading it went: `read`, `unreachable`, `unauthorized`, `failed`, or `not running` with the unit's status.

- A unit that could not be read is listed as unknown for every party. "No unit of this network hosts it" is said only when every unit was read.
- A parked unit is not asked, so its hosting is unknown.
- Aliases and operator parties are listed even when no node answers, with their hosting unknown.

## Package vetting

A matrix: packages as rows, participants as columns, and for each cell whether that participant has vetted that package. Filter packages by name or id. Each row also says which units' package stores hold the package, which is where its DAR was uploaded.

Any participant reports the vetting of every participant on its synchronizers, so Sandtable reads it from one participant and checks it against a second. The view says which two it used.

| Cell | Means |
| --- | --- |
| vetted | The source has a vetting record for that participant, and it lists the package |
| not vetted | The record was read, and does not list the package |
| unknown | No participant gave its vetting, the participant's id is not known, the source has no record for it, or the source and the check disagree. The reason is shown |

A disagreement is usually a topology change that has reached one participant and not the other yet. Disagreements are also listed on their own.

## Members

Read from the Admin API of every running node: each participant, and the SV's sequencer and mediator. For each synchronizer, its sequencers, its mediators, and its participants with their feature flags, each with when it was added and which nodes list it. A member that some nodes do not list yet is still propagating.

**Nodes read** shows each node whose Admin API was asked, and how it went.

## Transactions

Every topology transaction in every store the nodes hold, newest first: when it became valid, its mapping kind, serial, and operation, what it says in words, and which nodes hold it. Filter by store, mapping kind, a unit it names, or text.

A synchronizer's store is one store however many nodes hold it. For each row the view says which nodes hold it, which read the store and do not hold it, and which could not be read. Reading every validator as well as the SV is what shows a change propagating.

> **Note** The Admin API has no auth in any layout, and is reached on this machine only. The view says so in its header.

## The app filter

With the [app filter](opening.md#filtering-by-app) on, **Party hosting** lists the parties the selected apps' specs declare and those hosted on their validators, and the reads of their validators only. **Package vetting** shows their validators' participants as columns, and the packages uploaded to them. **Members** and **Transactions** are the synchronizer's, and are not filtered.

## Unknown is not missing

Every view follows the same rule: a read that fails is unknown, with its reason, never "not hosted", "not vetted", or "missing". A node that was not read is listed apart, and "on all" is said only when every node that holds a store holds the row.

## From the command line

| View | Command |
| --- | --- |
| Party hosting | `sandtable parties [--unit <id>] [--party <text>] [--refresh]` |
| Package vetting | `sandtable vetting [--package <text>] [--refresh]` |
| Members | `sandtable topology members [--synchronizer <id>]` |
| Transactions | `sandtable topology transactions [--store <key>] [--mapping <kind>] [--unit <id>] [--text <text>] [--limit <n>]` |
| Read again | `--refresh` on `parties` and `vetting`; `sandtable topology admin refresh` for the Admin API views |

The Ledger API views answer from a read at most five seconds old, the Admin API views from one at most ten seconds old. `--refresh` reads from the nodes now.
