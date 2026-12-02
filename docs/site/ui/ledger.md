# Ledger

The Ledger screen shows what each validator's participant holds: its updates, a party's view of them, transaction trees, active contracts with their fields, each contract's lifecycle, the workflow around a transaction, updates as they happen, and, for a transaction, what every participant holds of it. You run a workflow and see how each validator and each party sees it.

It has five tabs: **Overview**, **Updates**, **Active contracts**, **Live**, and **Privacy**.

## Addresses

Every view has its own address, so you, a colleague, or your app's own tooling can link straight to it. Paths are below `/ledger`:

| Path | Shows |
| --- | --- |
| `/ledger/units/<unit>` | The unit's updates, newest first. `?after=<offset>` keeps only those after an offset. `?automation=show` lists [network automation](#network-automation) too |
| `/ledger/units/<unit>/parties/<party>` | The same, as one party sees them |
| `/ledger/units/<unit>[/parties/<party>]/updates/<updateId>` | One transaction's tree |
| `/ledger/units/<unit>[/parties/<party>]/updates/latest[?after=<offset>]` | The newest update after the offset, or a wait for it |
| `/ledger/units/<unit>[/parties/<party>]/updates/<updateId>/workflow` | The transactions before and after one |
| `/ledger/units/<unit>[/parties/<party>]/contracts[?template=<template>]` | Active contracts, of one template or all |
| `/ledger/units/<unit>/contracts/<contractId>` | One contract's lifecycle |
| `/ledger/live[?unit=<unit>&party=<party>&template=<template>&automation=show]` | Updates as they happen, across units |
| `/ledger/privacy?update=<updateId>` | Who saw what of a transaction, on every validator |

`<party>` is an alias from the spec's seed, such as `alice`, or a full party id. An alias is looked up on that unit first, then on any unit: aliases are unique within a spec. A template is `Module:Template` (any package), `#package-name:Module:Template` (every version of that package), or a full template id as the ledger reports it.

Parties are shown by alias wherever the spec gives them one, with the full id in the tooltip.

## Overview

One update collector per participant unit, the SV and every validator, in a table. With the [app filter](opening.md#filtering-by-app) on, the table and the unit bar above **Updates** and **Active contracts** keep the selected apps' validators. Each row has: its state, the offset it has read up to, how many updates it has indexed and from which offset, the record time its node has reached, and why the state is what it is. Pick a unit to see its updates and active contracts.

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

The whole validator's list hides [network automation](#network-automation) unless you turn **Hide network automation** off, and says how many updates it hid on the page.

With `?after=<offset>`, the list keeps only updates with a greater offset and says "Since offset N" above it, with how many have arrived: note the ledger end before you try something, and see what it changed. Offsets are per unit, so the offset belongs to the unit in the path.

Open an update for its events as a tree. When the network has apps, **Apps** names those the update belongs to: the app of the unit it is read on, and the apps whose parties are its signatories, observers, acting parties, or witnesses, so a transaction between apps is marked as such even on one participant's view. The tree puts children under the exercise that caused them, and shows witnesses, arguments, choice arguments, and results. Arguments are decoded as described under [Fields](#fields). **Ask every unit** asks every other participant for the same update id. The update id is the same on every participant; offsets are not. **Workflow** and **Privacy view** are one click away.

### The newest update

`/ledger/units/<unit>[/parties/<party>]/updates/latest?after=<offset>` opens the newest update after the offset, as a tree. It is found once and stays while the page is open, so what you look at does not change under you; when a newer one arrives, the page offers it. When there is none yet, the page says so and waits: it opens the update as soon as Sandtable's collector reads it. Without `after`, it opens the unit's newest update.

## Active contracts

`/ledger/units/<unit>/contracts` lists the unit's active contracts at a stated offset. Without one, it reads at the ledger end and says which offset that was. Page through with the same offset, filter the page, and open a contract for its fields.

With `?template=` (or the **Template** field), only that template's contracts are listed, one column per field. The node's pages are read and filtered until a page is full, so the footer says how many the node returned for it.

### Fields

A contract's fields are decoded with the types of its template when Sandtable can read them: from the DARs the spec's seed names, with the stack's Daml-LF protos. Then a `Party` is shown by alias, a `ContractId` links to its contract, numbers are shown without trailing zeros (the exact value is in the tooltip), times in your local time, and records, variants, lists, maps, and optionals as what they are. Such a value is marked **typed**.

Otherwise, such as for a DAR uploaded outside the spec, the value is shown as the node returned it and marked **as returned**, with the reason. Only what the value shows is drawn: a string that is the id of a party Sandtable knows is shown as that party, and a string with the form of a contract id links to it. **Show JSON** shows the JSON the node returned, either way.

## A contract

`/ledger/units/<unit>/contracts/<contractId>` shows one contract as that unit's node returns it:

- Its state: **active** (read from the node's active contracts, at a stated offset), **archived**, **witnessed only** (the unit's parties saw it created but are not its stakeholders, so the unit does not see what happens to it next), **not on this unit**, or **unknown** with the reason.
- Its template, signatories, observers, and stakeholders, and its fields.
- Its lifecycle: the transaction that created it, every exercise with its choice, acting parties, and argument, and the one that archived it. Each transaction is linked.
- **Who sees it**: every participant's node, asked for the transaction that created it, as the privacy view asks. A node that returned the contract's created event **has it**.

The Ledger API has no read by contract id that Sandtable uses, so the contract's events are found by reading the updates Sandtable's index says touch its template, from the node. A link from a tree or a list carries the template (`?template=`) to narrow the search; without it, the active contracts are read first to find it. The page says what it searched, and when the search could not cover something, such as history older than the index holds, a read that failed, or a collector that is not up to date, it says so rather than call the contract absent. When the unit holds nothing of the contract, the page links to the same contract id on the other units.

## A workflow

`/ledger/units/<unit>/updates/<updateId>/workflow` shows the transactions around one:

- **Before**: the transactions that created the contracts it used.
- **This transaction**: its events.
- **After**: the transactions that later used the contracts it created.

Each transaction lists the units it was found on, with its offset there. The **Contracts** table says, for each contract, what was found and where the view ends: when this unit never saw a contract created, or hosts none of its stakeholders, the other units are asked, as the whole validator, and the page says so. **Privacy view of all** opens every transaction of the workflow in the privacy view.

## Live

`/ledger/live` lists updates as they happen, across units, one row per update id with every unit that holds it and its offset there. It opens with the newest ones Sandtable has indexed, then adds each update as a collector reads it, over the event stream: nothing is polled. Filter by unit, party (alias or id), and template; the filters are in the address. New rows are marked **new**. If the event stream closes, or updates arrive faster than they are sent one by one, the view says so.

Without a party filter, the view hides [network automation](#network-automation) and says how many of the newest updates it hid. An update is hidden only when it is automation on every unit that holds it.

When the network is composed of apps, an **Apps** column names the apps each update belongs to: those whose validators hold it, and those whose parties witnessed it. An update that belongs to two apps or more is marked as between them, such as **between Token registry and DEX**: a settlement the DEX runs against the registry's holdings. With the [app filter](opening.md#filtering-by-app) on, the list keeps the updates of the selected apps, so that settlement shows under either app.

## Network automation

Most of what a local network's ledger holds is made by Splice's own apps: each validator's liveness records, rewards, and wallet housekeeping, and the DSO's rounds. **Hide network automation**, above the whole validator's update list and above **Live**, leaves those out so your own transactions stand out. It is on by default, and the hint under it says how many updates it hid. Turning it off adds `?automation=show` to the address, so a link keeps the choice.

A transaction is network automation when both hold:

- Every template it touches is in a Splice module, such as `Splice.Amulet:Amulet` or `Splice.Wallet.Install:WalletAppInstall`.
- Every party that witnessed it is a network party: a unit's operator party (each validator's, and the SV's) or the DSO party.

Everything else is listed: a transaction one of your parties witnessed, one that touches a template of your DARs, a reassignment, a topology update, and a transaction Sandtable cannot judge, such as one witnessed by a party it does not know as a network party.

- A party's view hides nothing: it lists what that party witnessed.
- Each participant lists as witnesses only the parties it hosts, so the same transaction can be automation on one unit and not on another. On the SV, most transactions are automation, because it hosts only the SV's and the DSO's parties. **Live** hides an update only when it is automation on every unit that holds it.
- What the validators' own wallets do is automation too, such as a transfer between two validators' wallets: those are transactions of the operator parties. Turn the switch off to see them.
- The operator parties come from the network's status. While it cannot be read, only the DSO party is known, so less is hidden.

## Privacy

For each transaction, one cell per participant unit, decided from what each node answers when asked:

| Cell | Means |
| --- | --- |
| sees | The node returned the transaction. The cell lists its events and the hosted parties that witnessed them, and links to the update on that unit |
| no events | The node has reached the transaction's record time on its synchronizer and holds no update with this id |
| not linked then | The transaction is older than the participant's first update on that synchronizer: it connected later |
| unknown | Anything else: parked or not running, unreachable, too slow to answer, refusing the reader user, not caught up, pruned, or another error. The reason is shown |

> **Note** "No events" is not "nothing reached it". It means the participant holds no ledger events of the transaction for the parties it hosts. A participant whose party only fetched a contract receives that part of the transaction, confirms it, and pays traffic for it, yet has no event to show.

Reach it by picking updates in an update list, across pages, and choosing **Privacy view of … picked**; from the **Privacy view** button of a transaction tree, a contract, or a workflow; or from its tab, where you add update ids by hand. It compares up to 12 transactions. Every cell can show how it was decided.

## From the command line

Every `--party` takes an alias or an id. `--app` takes an [app](../concepts/spec.md#a-network-composed-of-apps)'s id, or several separated by commas: `ledger collectors --app` keeps those apps' validators, and `ledger recent --app` the newest updates those apps' validators hold or their parties witnessed. `ledger recent` also answers `apps`, the apps each update listed belongs to, by update id, so an update between two apps names both.

The command line and agents list everything unless asked: `--hideAutomation` on `updates` and `ledger recent` leaves out [network automation](#network-automation). `updates` then answers `hiddenAutomation`, how many it left out of the page, and `ledger recent` answers `automation`, with how many of the newest it left out and the network parties it judged by.

| Screen | Command |
| --- | --- |
| Overview | `sandtable ledger collectors [--app]` |
| Updates | `sandtable updates <unit> [--party] [--after <offset>] [--before <offset>] [--limit <n>] [--hideAutomation]` |
| An update | `sandtable tx <updateId> [--unit <unit>] [--party]` |
| Active contracts | `sandtable acs <unit> [--party] [--template] [--offset] [--pageSize] [--pageToken]` |
| A contract | `sandtable contract <unit> <contractId> [--party] [--template]` |
| A workflow | `sandtable workflow <unit> <updateId> [--party]` |
| A template's types | `sandtable ledger types <templateId>` |
| Live | `sandtable ledger recent [--unit] [--party] [--template] [--limit] [--app] [--hideAutomation]` |
| Privacy | `sandtable privacy <updateId>` |
| A unit's parties | `sandtable ledger parties <unit>` |

## Limits

- The index is in memory. After the daemon restarts, collectors read the history again from the nodes.
- The index keeps up to 20,000 updates or 16 MB per unit instance, and drops the oldest past that. Older history is read from the node. A contract's search reads only what the index points to, and says when its history is older than that.
- A search reads at most 200 updates; a contract whose template has more is searched partly, and the page says so.
- Fields are decoded only for templates in the DARs the spec's seed names.
- Traffic cost per transaction is shown when the node reports it. Nothing adds it up.
