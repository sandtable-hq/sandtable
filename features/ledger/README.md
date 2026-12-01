# features/ledger

The ledger views of milestone M2: each validator's updates, the view of one party, transaction trees, and active contracts. A developer runs a workflow and sees how each validator and each party sees it (PLAN.md sections 1, 8, and 14). From M3, the privacy view: for a transaction, what every participant holds of it (PLAN.md section 8.3).

```
shared/   routes, request and response types, CLI commands, pure view logic, and the privacy cells
server/   the ServerModule: update collectors, their index, the privacy view's evidence, and the /api/ledger routes
web/      the WebModule: the Ledger nav item and its screen, with the privacy view
```

## How it reads the ledger

**Collectors.** One collector per participant unit instance (the `sv` unit and every validator) reads the unit's updates as `st-reader`, the user with the right to read as any party. It follows PLAN.md section 8.2:

1. When it connects, it reads the latest pruned offset. If the node pruned past what was read, coverage restarts after the pruning offset and the gap is reported.
2. It reads pages forward from the last offset it read. A full page is followed by the next page at once.
3. At the end, it reads the ledger end with the record time the node has reached on each synchronizer, and polls every second.

It stores headers only, keyed by offset, so an update delivered twice is stored once, and reconnecting is reading the next page. Its state is one of the model's `COLLECTOR_STATES`:

| State | When |
| --- | --- |
| `idle` | The unit does not exist yet, or is being created or joined |
| `connecting` | Reading the pruned offset and the first page |
| `catching-up` | Pages come back full: the newest updates are not in the index yet |
| `live` | At the node's ledger end |
| `lagging` | At the node's ledger end, but the node's record time on a synchronizer is more than 90 seconds behind the newest another unit has reached there |
| `paused` | The unit is stopped, or collection stopped with the network |
| `offline` | The node cannot be reached, or the shared processes are restarting |
| `unauthorized` | The node refuses `st-reader` |
| `pruned-gap` | Reading after offsets the node pruned before Sandtable read them |
| `error` | Any other failure |

A failed read changes the state and keeps everything already read. It never empties the list.

**Following the network.** The collectors follow the snapshots the daemon delivers (`ctx.network.subscribe`), and read the network themselves only once, when they start. A new unit instance gets a collector, a parked one pauses, a removed one is labeled departed. Every status change is published on `ledger/collectors` and reported into the daemon's collector service, with the index as the source of its headers. The service gets the model's fields of each current instance; departed instances stay in this feature's own list only.

**The index.** Each unit instance's headers cover one range of offsets without a hole. The oldest headers are evicted past 20,000 headers or 16 MB per instance, and a pruned gap restarts the range. A removed unit instance's headers stay, labeled departed, up to eight instances. The index is in memory: after a daemon restart, collectors read the history again from the nodes.

**The node is the source of truth.** Lists come from the index, and history older than it holds from the node. An update's events, a party's view, active contracts, and parties are always read from the node. A party's view of an update is what the node returns with that party's filter, not something derived from the index.

## Routes

All under `/api/ledger`. Filtered reads are `POST` with a JSON body, because `RouteDef` carries no query string type and the web client sends none.

| Route | Returns |
| --- | --- |
| `GET /api/ledger/collectors` | Each participant unit's collector status, then departed ones |
| `POST /api/ledger/units/:unit/updates/page` `{ before?, limit?, party? }` | Headers, newest first, with the collector's status and where to page next |
| `POST /api/ledger/updates/:updateId/lookup` `{ unit?, party? }` | What each unit's node answers for the update id: found with its events, not found, or unknown with the reason |
| `POST /api/ledger/units/:unit/active-contracts/page` `{ offset?, party?, pageSize?, pageToken? }` | Active contracts at a stated offset. Without one, the ledger end, stated in the response |
| `GET /api/ledger/units/:unit/parties` | The parties the participant knows, with aliases from the spec |
| `GET /api/ledger/privacy/updates/:updateId` | The privacy view's row for the update id: what the transaction is, and one cell per participant unit |

Errors use the model's codes. A node that refuses `st-reader` is `node-unreachable`, not `unauthorized`, which means the session token.

The event topic `ledger/collectors` carries the same list as `GET /api/ledger/collectors` when a collector changes state or stores headers.

## CLI

`sandtable updates <unit> [--party] [--before] [--limit]`, `sandtable tx <updateId> [--unit] [--party]`, `sandtable acs <unit> [--party] [--offset] [--pageSize] [--pageToken]`, `sandtable privacy <updateId>`, `sandtable ledger collectors`, and `sandtable ledger parties <unit>`.

## Screen

The screen has four tabs: Overview, Updates, Active contracts, and Privacy. `/ledger` lists every unit's collector. `/ledger/units/<unit>` is the unit's update list and `/ledger/units/<unit>/contracts` its active contracts, under a bar with one button per participant unit and its collector's state, and a view picker for one party. Opening an update shows its events as a tree, with witnesses, arguments, and results as JSON, and can ask every other unit for the same update id. Lists show the collector's state next to them, and say when data is stale, incomplete, read from the node, or pruned.

`/ledger/privacy?update=<id>&update=<id>` is the privacy view: one row per transaction, at most 12, and one column per participant unit. It is reached by picking updates in an update list (across pages) and choosing "Privacy view", from the "Privacy view" button of a transaction tree, or from its tab, where update ids are added by hand. A "sees" cell lists the events and the hosted parties that witnessed them, and links to the update on that unit. An "unknown" cell gives its reason. Every cell can show how it was decided. A legend of the four cells, and what "no events" does not mean, is always on the screen.

## Privacy view

For one transaction and every participant unit (the `sv` unit and every validator), exactly one cell (PLAN.md section 8.3):

| Cell | When |
| --- | --- |
| sees | The node returned the transaction. The cell lists its events and the hosted parties that witnessed them |
| no events | The node answered `UPDATE_NOT_FOUND`, has reached the transaction's record time on its synchronizer, and its first update there is not newer than the transaction |
| not linked then | The node answered `UPDATE_NOT_FOUND`, and its first update on the synchronizer is newer than the transaction |
| unknown | Anything else, with the reason: the unit is parked or not running, the node cannot be reached or does not answer in time, it refuses the reader user, it has not reached the record time, it pruned the history that would say when it connected, or another error |

"No events" means no ledger events for the parties hosted there. It does not mean nothing of the transaction reached that participant: a party that only fetched a contract receives that part of the transaction, confirms it, and pays for it, yet has no event. The screen says so next to the matrix.

**Evidence comes from the nodes when asked** (`server/privacy.ts`). Every participant unit's node is asked at once, as `st-reader`, each question with a time limit of 5 seconds per node. Each question carries a signal (the model's `LedgerCallOptions`) that aborts when its limit passes or when the client that asked goes away, so the node's request is cancelled rather than left running. The read of a participant's first update is shared by every row that asks at the same time, so it is not cancelled with one of them: it finishes, and what it finds is remembered.

1. The update by id, with the participant-wide filter. `null` (canton-client's answer to `UPDATE_NOT_FOUND`) or a `NodeError` with that code is "not found". Any other failure is unknown.
2. For a node that does not have it: the transaction's record time on its synchronizer, converted to an offset there. `not-observed-yet` means the node has not reached that time.
3. For the same node: the record time of its first update on that synchronizer. Converting a time from before the participant joined returns offset 1 rather than failing (spike, F19), so this decides "not linked then".

A unit that is not running is not asked. When no node that was asked returns the update, the transaction's record time and synchronizer come from the index, which is navigation data: the cells are still the nodes' answers. When every node was asked and none has the update, and the index does not know it either, the route answers `not-found`. If some unit could not be asked, the row comes back with every cell unknown instead, because absence is not established.

**The first update, cheaply.** When the collector's index for the unit's current instance holds its history from offset 1 (nothing evicted, nothing pruned), the oldest header on the synchronizer is the first update, and nothing is read. When the index holds no header on that synchronizer, the node is read only after what the index covers. Otherwise the node's first pages are read, up to 5 pages of 200, which fails as unknown if the node pruned that history. A participant's first update never changes, so once known it is remembered per participant id and synchronizer, up to 2000 entries, for the life of the daemon. A removed and re-added unit has a new participant id.

**Parties.** "Sees" names the witnesses of the events the node returned for its participant-wide read, which are parties that participant hosts. The view does not read the participant's party list as well: the update read already names them, and the privacy view stays with the reads PLAN.md section 14 lists for it. That a wildcard read returns only the hosting participant's parties as witnesses is what the qualification suite checks, not something verified yet.

## Tests

```sh
node --test "features/ledger/**/*.test.ts"
```

The collector runs against a scripted Ledger API through the fixture scenarios of section 8.6 that apply before reassignments: a clean run, a reconnect in the middle of a page, duplicate delivery, a stopped unit, an unauthorized read, a pruned offset, and a lagging validator. The routes, the index, the supervisor, the view logic, and the privacy cells have their own tests. The fakes are in `server/testing.ts` until `packages/testkit` provides recorded fixtures.

The privacy view's evidence (`server/privacy.test.ts`) runs against the testkit's `FakeNodeAccess`: every cell kind, a validator that joined after the transaction, one that lags, one parked, one that refuses the reader user, one that is down, one that never answers, a fetch-only informee, the first update from the index, from the node, and remembered, pruning, the record time from the index, an unknown id, and the route.

`e2e/ledger/ledger.qual.ts` is the qualification suite for this feature's part of the `ledger` capability. It needs a running daemon and network. `e2e/privacy/privacy.qual.ts` is the `privacy` capability's suite: a network of its own with three validators, a two-party workflow, a fetch-only informee, a parked validator, and one added later. It needs the DAR built from `e2e/privacy/daml`, named in `SANDTABLE_QUAL_PRIVACY_DAR`. It has not been run yet.

## Not done yet

- Reassignment and topology events in the update stream (M4), and their fixture scenarios.
- Traffic cost per transaction is shown when the node reports it, but nothing aggregates it (M5).
- The privacy view knows one synchronizer per transaction. A reassignment, which has a source and a target, waits for M4.
- What the privacy view remembers of first updates is in memory, like the index.
- The index is not kept across daemon restarts.
