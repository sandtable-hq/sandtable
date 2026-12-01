# features/topology

Answers the M2 question "which participants host this party, and have they vetted my package" without leaving the UI (PLAN.md section 18). Two read-only views, both read from the Ledger API of the network's own participants:

- **Party hosting.** Every party the participants know, and the units whose participant hosts it.
- **Package vetting.** Packages as rows, participants as columns, and for each cell whether that participant has vetted that package.

From M3, two more, read from the Admin API of every running node (PLAN.md sections 8.4 and 18):

- **Members.** Each synchronizer's sequencers, mediators, and participants with their trust certificates, and which nodes list each one.
- **Transactions.** Every topology transaction in every store the nodes hold, newest first, keyed by store, mapping kind, mapping key, and serial, and which nodes hold each one. Reading each validator as well as the SV is what shows a change propagating.

Nothing here changes a node.

## Where things are

| Path | Holds |
| --- | --- |
| `shared/types.ts` | Response types: `PartyHosting`, `VettingMatrix`, `TopologySnapshot`, and how each unit's read went |
| `shared/admin-types.ts` | M3 response types: `TopologyMembers`, `TopologyTimeline`, `AdminTopology`, the nodes read, and where each row stands on them |
| `shared/routes.ts` | Routes, the event topics, and the CLI commands |
| `shared/view.ts`, `shared/admin-view.ts` | Pure filters and presentation, used by the server for CLI queries and by the web screens |
| `server/read.ts` | Reads the nodes through `NodeAccess`, with a timeout on every call |
| `server/derive.ts` | Turns what was read into the two M2 views. Pure |
| `server/admin-read.ts` | Reads every running node's Admin API: its stores, then every mapping kind's history in each |
| `server/admin-derive.ts` | Turns that into members and the timeline. Pure |
| `server/cache.ts` | The short caches and the event publishing |
| `server/index.ts` | The `ServerModule`, named `topology` |
| `web/` | The `WebModule`: one nav item, `/topology`, with the four views loaded lazily |
| `../../e2e/topology/` | The qualification scenario, against a running daemon |

## API

| Route | Returns |
| --- | --- |
| `GET /api/topology/parties` | `PartyHosting`. Query `unit` keeps parties hosted on that unit, `party` keeps parties whose alias or id contains the text |
| `GET /api/topology/vetting` | `VettingMatrix`. Query `package` keeps packages whose name or id contains the text |
| `POST /api/topology/refresh` | `TopologySnapshot`, both views read from the nodes now |
| `GET /api/topology/members` | `TopologyMembers`. Query `synchronizer` keeps the synchronizer whose id is or starts with the text |
| `GET /api/topology/transactions` | `TopologyTimeline`, newest first. Query `store` (a store key), `mapping` (a mapping kind), `unit` (entries that name the unit), `text` (in the key or the description), `limit` (the newest this many) |
| `POST /api/topology/admin/refresh` | `AdminTopology`, members and transactions read from every node's Admin API now |

The M2 GET routes answer from a read at most five seconds old. Requests that arrive during a read share it, and a refresh joins a read already running. A read whose content differs from the last one is published on the event topic `topology/snapshot`, so another tab or the CLI's refresh updates an open screen. The Admin API routes do the same with a read at most ten seconds old, which lists every store of every node, and the topic `topology/admin`.

CLI commands, from `cliCommands` in `shared/`: `sandtable parties [--unit <id>] [--party <text>] [--refresh]`, `sandtable vetting [--package <text>] [--refresh]`, `sandtable topology members [--synchronizer <id>]`, `sandtable topology transactions [--store <key>] [--mapping <kind>] [--unit <id>] [--text <text>] [--limit <n>]`, and `sandtable topology admin refresh`. `--refresh` (query `refresh=true`) reads from the nodes now instead of from the cache, as `POST /api/topology/refresh` does for the screen.

## How it reads

Every call is made as `ledger-api-user`, the admin user Sandtable has on every participant. Listing every party and every participant's vetting needs admin rights.

1. The network snapshot gives the units. Units with a participant, the sv unit and the validators, are asked unless their status says the node is not up: absent, creating, removing, stopped (parked), or departed.
2. Each unit is asked for its participant id, its parties, and its package store, in parallel. Each call has a timeout of 15 seconds.
3. Vetting is asked of one participant and then of a second. Any participant reports the vetting of every participant on its synchronizers, departed ones included (spike, F19), so one read covers the network, and the second checks it. Units that answered for their parties are tried first, the sv unit before validators. Units that were unreachable or refused Sandtable's user are not asked again.
4. Aliases come from state, which records the party id each alias resolved to, and the spec says which of them it declares.

## Unknown is not absent

A read that fails reports unknown. It never reports absent (PLAN.md section 2, principle 5).

- Every unit carries how its read went: `ok`, `unreachable`, `unauthorized`, `failed`, or `not-running` with the unit's status. A timeout is `unreachable`.
- A party lists the units that host it and, separately, the units that were not read. "No unit of this network hosts it" is said only when every unit was read.
- A parked unit is not asked, so its hosting is unknown. Its vetting is still known, because vetting lives on the synchronizer and the other participants report it.
- A vetting cell is `vetted` or `not-vetted` only when the source has a vetting record for that participant on that synchronizer. `not-vetted` means the record was read and does not list the package.
- A cell is `unknown`, with its reason, when no participant gave its vetting, when the participant id of the unit is not known, when the source has no record for that participant, or when the source and the check disagree. Disagreements are also listed on their own: they are usually a topology change that has reached one participant and not the other yet.
- Aliases and operator parties are listed even when no node answers, with their hosting unknown.

## Columns of the matrix

One column per participant per synchronizer: the network's units in network order, then departed units that still have vetting on that synchronizer, then participants the network does not know. A unit's participant id comes from the node, then from state, then from a vetting entry that names the unit. In M2 a network has one synchronizer, so the screen shows one set of columns. With more, it shows one synchronizer at a time.

A row's name and version come from a package store first, then from the vetting entries. `uploadedTo` lists the units whose package store holds the package, which is where its DAR was uploaded. It covers only units whose packages were read.

## Tests

```sh
node --test "features/topology/**/*.test.ts"
```

`server/topology.test.ts` runs the reads and the routes against small fakes of `ServerContext`, `NodeAccess`, and `LedgerApi`. `server/admin.test.ts` runs the Admin API reads, the derivation, and the routes against the testkit's `FakeAdmin`, with a change recorded on some nodes and not others to show propagation. `shared/view.test.ts` and `shared/admin-view.test.ts` cover the filters and the words the screens show. The screens themselves keep no logic beyond calling those functions.

The qualification scenarios in `e2e/topology/topology.qual.ts` and `e2e/topology/admin.qual.ts` need a running daemon and network, and only read.

## How the Admin API views read

Through `NodeAccess.admin(unit)`, which has no actor: the Admin API has no auth in any layout, and it is reached on loopback only (PLAN.md section 6.6). The screen says so.

1. The network snapshot gives the nodes: each unit's participant, and the sv unit's sequencer and mediator, in network order. A node whose unit is not up (absent, creating, removing, stopped, departed) is not asked and reads as `not-running`.
2. Each node is asked for its stores. Temporary stores are left out. A node that publishes no Admin API endpoint, or does not answer, is recorded with why.
3. For each node, each of its stores, and each mapping kind (namespace delegations, owner-to-key, trust certificates, vetted packages, party-to-participant, mediator and sequencer states), the whole history is listed. At most eight calls run at once, each with a timeout of 15 seconds.
4. A synchronizer's store is one store however many nodes hold it, named by its logical synchronizer id: a node that names it by its physical id (the logical id followed by `::<protocol version>-<serial>`) is matched to the same store. An authorized store belongs to its node, `authorized:<unit>/<node>`.
5. Every timeline row and every member says, for each node that holds the store, whether that node holds it (`seenBy`), read that store and kind and does not hold it (`missingAt`), or could not be read (`unknownAt`). A node whose stores could not be listed, a parked unit included, is unknown for every synchronizer store, because whether it holds them is not known.
6. Members come from the mappings in effect on each node: the latest serial of each key, if it adds or replaces and has not ended. Sequencers and mediators from the sequencer and mediator states, participants from trust certificates. A removed trust certificate drops its participant from the members and stays in the timeline. A participant is matched to its unit by its uid, with or without the `PAR::` prefix; departed units keep their name, and any other participant is foreign.
7. A timeline row's `units` are this network's units the mapping names, so the view can filter by unit.

Unknown is never drawn as missing: a node that was not read is listed apart, and "on all" is said only when every node that holds the store holds the row.

What M3 left for later: a collector that polls the Admin API in the background and reports its state through the collector service (PLAN.md section 8.4); these views read on demand, like the M2 ones. A hosting permission per hosting unit, and hosting participants that are departed or foreign, in the M2 party view, which the party-to-participant rows now carry. The Ledger API reads stay as the cross-check.

Not verified against a live node: everything the Admin API client lists in `packages/canton-client/README.md`, and that every node of a synchronizer reports the same store under one logical id. The qualification scenario `e2e/topology/admin.qual.ts` checks both.

## Known limits

- Vetting is read from at most two participants, and each reports only the synchronizers it is connected to. With several synchronizers (M4), a synchronizer that neither is connected to is missing. Reading from one participant per synchronizer fixes that when M4 needs it.
- A party hosted only by a departed or foreign participant is shown as hosted by no unit of this network in the party view. Its party-to-participant mapping, with the hosting participant, is in the transactions view.
- The vetting matrix of a large network is a few hundred rows. The screen renders every row that matches the filter.
