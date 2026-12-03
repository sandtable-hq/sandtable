# features/ledger

The ledger views of milestone M2: each validator's updates, the view of one party, transaction trees, and active contracts. A developer runs a workflow and sees how each validator and each party sees it (PLAN.md sections 1, 8, and 14). From M3, the privacy view: for a transaction, what every participant holds of it (PLAN.md section 8.3). From phase A3, views with their own addresses: parties by alias, updates after an offset and the newest one, contracts by template with decoded fields, a contract's lifecycle, the workflow around a transaction, and updates as they happen across units (PLAN.md section 18, A3).

```
shared/   routes, request and response types, CLI commands, pure view logic, the privacy cells, template references,
          aliases, the value decoder, and the lifecycle and live presentation
server/   the ServerModule: update collectors, their index, the privacy view's evidence, template types from the
          spec's DARs, contract searches and workflows, and the /api/ledger routes
web/      the WebModule: the Ledger nav item and its screen, with the privacy, contract, lineage, and live views
```

## How it reads the ledger

**Collectors.** One collector per participant unit instance (the `sv` unit and every validator) reads the unit's updates as `st-reader`, the user with the right to read as any party. It follows PLAN.md section 8.2:

1. When it connects, it reads the latest pruned offset. If the node pruned past what was read, coverage restarts after the pruning offset and the gap is reported.
2. It reads pages forward from the last offset it read. A full page is followed by the next page at once.
3. At the end, it reads the ledger end with the record time the node has reached on each synchronizer, and polls every second.

It stores headers only, keyed by offset, so an update delivered twice is stored once, and reconnecting is reading the next page. Each header (`LedgerHeader`, `shared/roots.ts`) adds `roots` to the model's: the update's root actions in the unit's view, each an exercise's choice, template, interface, and acting parties, or a create's template and signatories, each distinct one once. Headers read from the node for older history carry them too. Its state is one of the model's `COLLECTOR_STATES`:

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
| `POST /api/ledger/units/:unit/updates/page` `{ before?, after?, limit?, party?, hideAutomation? }` | Headers, newest first, with the collector's status and where to page next |
| `POST /api/ledger/updates/:updateId/lookup` `{ unit?, party? }` | What each unit's node answers for the update id: found with its events, not found, or unknown with the reason |
| `POST /api/ledger/units/:unit/active-contracts/page` `{ offset?, party?, pageSize?, pageToken? }` | Active contracts at a stated offset. Without one, the ledger end, stated in the response |
| `GET /api/ledger/units/:unit/parties` | The parties the participant knows, with aliases from the spec |
| `GET /api/ledger/privacy/updates/:updateId` | The privacy view's row for the update id: what the transaction is, and one cell per participant unit |
| `GET /api/ledger/templates/:templateId/types` | A template's fields, signatories, observers, key, and choices, with every data type they reach, from the spec's DARs: `read`, `no-dar`, or `unknown` with the reason |
| `POST /api/ledger/units/:unit/contracts/:contractId` `{ party?, template? }` | The contract's lifecycle: created event, uses, the archive, its state, and what the search covered |
| `POST /api/ledger/units/:unit/updates/:updateId/lineage` `{ party? }` | The update, the contracts it used and created, and the transactions before and after, with the units each was seen on and where the view ends |
| `POST /api/ledger/live` `{ unit?, party?, template?, workflow?, step?, limit?, app?, hideAutomation? }` | The newest headers across units that match, newest first by record time, with the filter as resolved and the collectors' statuses |

`updates` also takes `after`, and `active-contracts/page` takes `template`. `updates` and `live` take `hideAutomation` (below). Every `party` is a party id or an alias from the spec's seed, resolved with the connection contract (`ctx.network.env()`) on the unit the request names first, then on any unit; the response states the id. An alias that cannot be resolved is `not-found` with the aliases there are; an env that cannot be read is `internal`. Neither falls back to every party's view.

A template is `Module:Template`, `#package-name:Module:Template`, or a full template id. A package name is resolved against the packages the unit lists (`LedgerApi.packages`, as the reader user): every version of that package matches. With a template, `active-contracts/page` reads the node's pages and filters them until it has `pageSize` contracts or the node has no more, at most 20 pages, and returns every match of the pages it read, so the next page token skips none.

Errors use the model's codes. A node that refuses `st-reader` is `node-unreachable`, not `unauthorized`, which means the session token.

**Workflow steps** (`server/workflows.ts`, milestone W, phase W2). When the app specs list workflow specs, `live` and `lookup` first bring each unit's matching up to its newest indexed update, with `packages/workflow-match`: one pass per unit instance, oldest first, from where the last request stopped, reading from the node (as `st-reader`, every party) only the updates that touch a template a workflow names or one that implements an interface it names, from the seed's DARs. One request at a time advances a unit. The specs are read with `packages/store` on every request, and a change to them starts every pass over. A read that fails stops that unit's pass there with the reason. `live` takes `workflow` (`<app>/<id>`) and `step`, which keep the headers whose update is matched to that workflow or step, by those merged steps (an unplaced update counts under each step it fits, and an update no unit has matched yet is left out), and answers `workflows`: the options for the filter, each listed update's steps merged across units (`mergeLabels`: the submitting participant's, the one that reports paid traffic, whenever its matching has reached the update; otherwise a unit that placed it is believed over one that left it unplaced), each unit's coverage, and how many problems the specs have; null without workflow specs. `lookup` answers `workflows` with each found unit's steps, or why they are unknown. An unknown workflow or step is `not-found` with the ones there are.

The event topic `ledger/collectors` carries the same list as `GET /api/ledger/collectors` when a collector changes state or stores headers. `ledger/updates` carries the headers a collector stored while it was already live, `{ unit, instanceId, headers, dropped }`: updates as they happen, never history read while catching up. Each publish sends at most 100 headers per unit instance, the newest, and counts the rest in `dropped`. It is sent before the statuses that count the same headers.

**Network automation** (`shared/automation.ts`). A transaction is network automation when every template it touches is in a Splice module and every party that witnessed it is a network party: a unit's operator party, from the network snapshot (the last one seen when it cannot be read), or a party whose hint is `DSO`. Anything else is kept, including anything it cannot judge. With `hideAutomation`, `updates` skips such headers as this unit's node shows them, still fills the page, and answers `hiddenAutomation`, how many it skipped up to the last header returned. `live` judges across units: an update is left out only when every unit's header of it is automation, and the automation headers of an update that is listed stay, so it keeps every unit that holds it. It answers `automation`, with the network parties it judged by, so the web judges what arrives the same way, and how many update ids it left out that are newer than the oldest header listed. Without `hideAutomation`, both list everything, as before, and answer null.

## CLI

`sandtable updates <unit> [--party] [--after] [--before] [--limit] [--hideAutomation]`, `sandtable tx <updateId> [--unit] [--party]`, `sandtable acs <unit> [--party] [--template] [--offset] [--pageSize] [--pageToken]`, `sandtable contract <unit> <contractId> [--party] [--template]`, `sandtable lineage <unit> <updateId> [--party]`, `sandtable ledger types <templateId>`, `sandtable ledger recent [--unit] [--party] [--template] [--limit] [--app] [--hideAutomation]`, `sandtable privacy <updateId>`, `sandtable ledger collectors [--app]`, and `sandtable ledger parties <unit>`.

## Screen

The screen has five tabs: Overview, Updates, Active contracts, Live, and Privacy. Its paths are listed in `shared/view.ts` and in `docs/site/ui/ledger.md`; `<party>` in any of them is an alias or a party id. Parties are shown by alias everywhere (`web/parts.tsx`, from `GET /api/env/public`, kept current from the `env` topic). `/ledger` lists every unit's collector. `/ledger/units/<unit>` is the unit's update list and `/ledger/units/<unit>/contracts` its active contracts, under a bar with one button per participant unit and its collector's state, and a view picker for one party. Opening an update shows its events as a tree, with witnesses, arguments, and results as JSON, and can ask every other unit for the same update id. Lists show the collector's state next to them, and say when data is stale, incomplete, read from the node, or pruned.

Phase A3 adds:

- `?after=<offset>` on update lists, with a "since offset N" line, and `updates/latest[?after=]`, which resolves to the newest update after the offset once, keeps it while the page is open, offers a newer one, and waits when there is none: the collectors' events mark its query stale.
- `contracts?template=`, one column per field. Values are decoded by `shared/values.ts`: with the template's types, by type; without, as the node returned them, drawing only a known party id as a party and a contract id by its form, and saying which.
- `contracts/<contractId>`: the lifecycle, the fields, and who sees it, from the privacy row of the creating transaction.
- `updates/<updateId>/lineage`: the transactions before and after, and where the unit's view ends.
- `/live?unit=&party=&template=&workflow=&step=`: the newest headers, then `ledger/updates` as it arrives, one row per update id across units. With workflow specs, a Workflow column, and what arrives is marked new and the list read again, at most once a second, since only the daemon knows an update's steps.

Without a party, the update list and the live view hide network automation, with a switch and the count of what was hidden; `?automation=show` turns it off and keeps that in the address. A party's view hides nothing.

Everything that changes when a unit stores new updates (the newest pages, `latest`, a contract's lifecycle, a lineage) has a cache key under the unit's `latestPrefix`, so an open view reads it again.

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

## Contracts, workflows, and types (phase A3)

**Template types** (`server/dar-types.ts`) are read with `packages/dar` from the DARs the spec's seed names, resolved against the spec's folder, with the stack's proto cache (`.sandtable/cache/protos/<stack id>`). Read DARs are kept by path, size, and modification time, eight at a time. A package no readable DAR holds is `no-dar`; when a DAR or the protos could not be read, `unknown`. DARs uploaded through the deploy feature but not in the spec are not read: features do not read each other's files, and the hello sample's DARs are in its spec.

**A contract's events** (`server/trace.ts`). The Ledger API this feature uses has no read by contract id, so the index says which of the unit's updates touch the contract's template (a header lists every template its events name, so a created event, an exercise, and an archive all count), and those are read from the node by update id, eight at a time, at most 200 per search. Without a template, the node's active contracts are read first, up to 10 pages of 500, to find it. The answer says what the search covered: the offsets, the template, how many updates were read, and every gap, such as history older than the index holds (only when the contract's creation was not found), a collector that is not live (only when its archive was not found), a read that failed, or the 200-update limit. Its state is:

| State | When |
| --- | --- |
| `archived` | A consuming exercise or an archived event was found |
| `active` | No archive was found, and the node's active contracts, read with the stakeholders this unit hosts, hold it at a stated offset |
| `not-a-stakeholder` | The unit's parties witnessed its creation but none is a signatory or observer, so the unit will not see what happens next |
| `not-here` | The search covered everything with no gap and found no event: the unit's parties neither hold it nor saw it |
| `unknown` | Anything else, with the reason |

**A lineage** reads the update, takes the contracts it exercised or archived (inputs) and created (outputs), and searches for each input's creation before it and each output's uses after it, on the unit. Where the unit's view ends, the other running participant units are searched too, as the whole validator: an input whose creation the unit does not hold, and an output of which the unit hosts no stakeholder. Steps are grouped by update id, with every unit and offset each was found at.

## Tests

```sh
node --test "features/ledger/**/*.test.ts"
```

The collector runs against a scripted Ledger API through the fixture scenarios of section 8.6 that apply before reassignments: a clean run, a reconnect in the middle of a page, duplicate delivery, a stopped unit, an unauthorized read, a pruned offset, and a lagging validator. The routes, the index, the supervisor, the view logic, and the privacy cells have their own tests. The fakes are in `server/testing.ts` until `packages/testkit` provides recorded fixtures.

Phase A3: every path and search string of the screen, and the cache keys (`shared/view.test.ts`); template references, matching, and aliases (`shared/templates.test.ts`); the value decoder for every type the JSON Ledger API encodes, without types, and against mismatches (`shared/values.test.ts`); the lifecycle and live presentation (`shared/lifecycle.test.ts`); template types from the hello sample's DAR with the committed protos, and every no-dar and unknown case (`server/dar-types.test.ts`); aliases, `after`, contracts by template, and the live route (`server/routes.test.ts`); live batches (`server/supervisor.test.ts`); and lifecycles and workflows against the testkit's `FakeNodeAccess` (`server/trace.test.ts`). The fake nodes do not run Daml: a created contract's signatories are the act-as parties, and an exercise only archives. So the workflow tests build the hello sample's three transactions from what they do record, a submission with an exercise and a create, and append updates by hand for a unit that only witnessed a creation, or used a contract it never saw created. A live network adds real transaction trees, where a create is the child of the exercise that caused it and its witnesses include the exercise's informees, divulged and disclosed contracts, and interface choices, whose arguments are not among the template's choices and are shown as returned.

The privacy view's evidence (`server/privacy.test.ts`) runs against the testkit's `FakeNodeAccess`: every cell kind, a validator that joined after the transaction, one that lags, one parked, one that refuses the reader user, one that is down, one that never answers, a fetch-only informee, the first update from the index, from the node, and remembered, pruning, the record time from the index, an unknown id, and the route.

`e2e/ledger/ledger.qual.ts` is the qualification suite for this feature's part of the `ledger` capability. It needs a running daemon and network. `e2e/privacy/privacy.qual.ts` is the `privacy` capability's suite: a network of its own with three validators, a two-party workflow, a fetch-only informee, a parked validator, and one added later. It needs the DAR built from `e2e/privacy/daml`, named in `SANDTABLE_QUAL_PRIVACY_DAR`. It has not been run yet.

## Not done yet

- A read by contract id (`/v2/events/events-by-contract-id`) would find a contract's creation and archive without searching. It needs a `LedgerApi` function, a model change.
- The JSON Ledger API's encoding of records (`verbose: false`) is taken to be objects with field names, as the deploy feature's table says. The ledger qualification suite is where to confirm it; the decoder shows a record that is not an object as returned.

- Reassignment and topology events in the update stream (M4), and their fixture scenarios.
- Traffic cost per transaction is shown when the node reports it, but nothing aggregates it (M5).
- The privacy view knows one synchronizer per transaction. A reassignment, which has a source and a target, waits for M4.
- What the privacy view remembers of first updates is in memory, like the index.
- The index is not kept across daemon restarts.
