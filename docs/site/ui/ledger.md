# Ledger

The Ledger screen shows what each validator's participant holds. You can read its updates, a party's view of them, transaction trees, active contracts with their fields, each contract's lifecycle, and the lineage of a transaction: the transactions before and after it. You can also follow updates as they happen and see what every participant holds of a transaction. That lets you run a workflow and see how each validator and each party sees it.

It has five tabs: **Overview**, **Updates**, **Active contracts**, **Live**, and **Privacy**.

## Addresses

Every view has its own address, so you, a colleague, or your app's own tooling can link straight to it. Paths are below `/ledger`:

| Path | Shows |
| --- | --- |
| `/ledger/units/<unit>` | The unit's updates, newest first. `?after=<offset>` keeps only those after an offset. `?automation=show` lists [network automation](#network-automation) too |
| `/ledger/units/<unit>/parties/<party>` | The same, as one party sees them |
| `/ledger/units/<unit>[/parties/<party>]/updates/<updateId>` | One transaction's tree |
| `/ledger/units/<unit>[/parties/<party>]/updates/latest[?after=<offset>]` | The newest update after the offset, or a wait for it |
| `/ledger/units/<unit>[/parties/<party>]/updates/<updateId>/lineage` | The transactions before and after one |
| `/ledger/units/<unit>[/parties/<party>]/contracts[?template=<template>]` | Active contracts, of one template or all |
| `/ledger/units/<unit>/contracts/<contractId>` | One contract's lifecycle |
| `/ledger/live[?unit=<unit>&party=<party>&template=<template>&automation=show]` | Updates as they happen, across units |
| `/ledger/privacy?update=<updateId>` | Who saw what of a transaction, on every validator |

`<party>` is an alias from the spec's seed, such as `alice`, or a full party id. An alias is looked up on that unit first and then on any unit, which works because aliases are unique within a spec. A template is `Module:Template` (any package), `#package-name:Module:Template` (every version of that package), or a full template id as the ledger reports it.

Parties are shown by alias wherever the spec gives them one, with the full id in the tooltip.

## Overview

The overview is a table with one update collector per participant unit, the SV and every validator. With the [app filter](opening.md#filtering-by-app) on, the table and the unit bar above **Updates** and **Active contracts** keep the selected apps' validators. Each row shows the collector's state, the offset it has read up to, how many updates it has indexed and from which offset, the record time its node has reached, and why the state is what it is. Pick a unit to see its updates and active contracts.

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

A failed read changes the state, and the list keeps everything already read instead of emptying.

## Updates

`/ledger/units/<unit>` lists the unit's updates, newest first, with their offset, record time, kind, update id, choice, acting parties, templates, witnesses, and command id.

**Choice** and **Acting parties** say what started each transaction: the choice of each of its root actions, the ones nothing else in the transaction caused, and the parties that exercised it. A root create shows **create**, and its signatories, who authorized it, stand in for acting parties. A participant sees only the part of a transaction its parties take part in, so on a unit that sees only a leg of a settlement, the root is that leg. Hover over the choice for its template and the interface it comes through. **Older** pages back. History older than the index holds is read from the node, and the list says so.

Above it, a bar has one button per participant unit, with its collector's state, and a view picker for **The whole validator** or one party. A party's view is what the node itself returns with that party's filter, rather than something Sandtable works out.

The whole validator's list hides [network automation](#network-automation) unless you turn **Hide network automation** off, and says how many updates it hid on the page.

With `?after=<offset>`, the list keeps only updates with a greater offset and says so above it ("Only bank-a's updates after offset N"), with how many have arrived. That way you can note the ledger end before you try something, and then see what it changed. Offsets are per unit, so the offset belongs to the unit in the path.

Open an update to see its events as a tree. When the apps list workflow specs, **Workflow step** names the steps the update was matched to on that unit, legs included, or says why that is unknown. When the network has apps, **Apps** names the apps the update belongs to. Those are the app of the unit it is read on and the apps whose parties are its signatories, observers, acting parties, or witnesses, so a transaction between apps is marked as such even on one participant's view. The tree puts children under the exercise that caused them, and shows witnesses, arguments, choice arguments, and results, with arguments decoded as described under [Fields](#fields). **Ask every unit** asks every other participant for the same update id. The update id is the same on every participant, while each participant has its own offsets. **Lineage**, **Privacy view**, and **Traffic** are one click away, and **Traffic** shows what the transaction cost on the [Traffic](traffic.md) screen.

### The newest update

`/ledger/units/<unit>[/parties/<party>]/updates/latest?after=<offset>` opens the newest update after the offset, as a tree. The page finds it once and keeps it while it is open, so what you look at stays put. When a newer one arrives, the page offers it. If there is none yet, the page says so and waits, then opens the update as soon as Sandtable's collector reads it. Without `after`, it opens the unit's newest update.

## Active contracts

`/ledger/units/<unit>/contracts` lists the unit's active contracts at a stated offset. If you give no offset, it reads at the ledger end and says which offset that was. You can page through at the same offset, filter the page, and open a contract to see its fields.

With `?template=` (or the **Template** field), only that template's contracts are listed, with one column per field. Sandtable reads and filters the node's pages until a page is full, so the footer says how many contracts the node returned for it.

### Fields

When Sandtable can read the types of a contract's template, it decodes the contract's fields with them. It reads the types from the DARs the spec's seed names, with the stack's Daml-LF protos. In a decoded value, a `Party` is shown by alias, a `ContractId` links to its contract, and numbers are shown without trailing zeros, with the exact value in the tooltip. Times are shown in your local time, and records, variants, lists, maps, and optionals as what they are. Such a value is marked **typed**.

Otherwise, such as for a DAR uploaded outside the spec, the value is shown as the node returned it and marked **as returned**, with the reason. In that case Sandtable draws only what the value itself shows. A string that is the id of a party Sandtable knows is shown as that party, and a string with the form of a contract id links to it. Either way, **Show JSON** shows the JSON the node returned.

## A contract

`/ledger/units/<unit>/contracts/<contractId>` shows one contract as that unit's node returns it:

- Its state, which is **active** (read from the node's active contracts, at a stated offset), **archived**, **witnessed only** (the unit's parties saw it created but are not its stakeholders, so the unit does not see what happens to it next), **not on this unit**, or **unknown** with the reason.
- Its template, signatories, observers, and stakeholders, and its fields.
- Its lifecycle, from the transaction that created it, through every exercise with its choice, acting parties, and argument, to the one that archived it. Each transaction is linked.
- **Who sees it** asks every participant's node for the transaction that created the contract, as the privacy view does. A node that returned the contract's created event **has it**.

The Ledger API has no read by contract id that Sandtable uses. To find the contract's events, Sandtable reads from the node the updates its index says touch the contract's template. A link from a tree or a list carries the template (`?template=`) to narrow the search. Without the template, the active contracts are read first to find it. The page says what it searched. When the search could not cover something, such as history older than the index holds, a read that failed, or a collector that is not up to date, the page says so instead of calling the contract absent. When the unit holds nothing of the contract, the page links to the same contract id on the other units.

## Lineage

`/ledger/units/<unit>/updates/<updateId>/lineage` shows the transactions around one:

- **Before** lists the transactions that created the contracts it used.
- **This transaction** shows its events.
- **After** lists the transactions that later used the contracts it created.

Each transaction lists the units it was found on, with its offset on each. For each contract, the **Contracts** table says what was found and where the view ends. When this unit never saw a contract created, or hosts none of its stakeholders, the other units are asked, as the whole validator, and the page says so. **Privacy view of all** opens every transaction of the lineage in the privacy view.

## Live

`/ledger/live` lists updates across units as they happen, with one row per update id that shows the units holding it and its offset on each: the first three, and how many more, which their tooltip lists. **Choice** and **Acting parties** are as in [Updates](#updates), from the submitting participant's view when it holds the update (it is the one that reports the traffic paid), and otherwise from the first unit's; the choice's tooltip names the unit. It opens with the newest updates Sandtable has indexed, then adds each update as a collector reads it. The updates arrive over the event stream rather than by polling. You can filter by unit, party (alias or id), and template, and the filters are part of the address. New rows are marked **new**. If the event stream closes, or updates arrive too fast to send one by one, the view says so.

Without a party filter, the view hides [network automation](#network-automation) and says how many of the newest updates it hid. An update is hidden only when it is automation on every unit that holds it.

When the network is composed of apps, an **Apps** column names the apps each update belongs to, which are those whose validators hold it and those whose parties witnessed it. A topology update, such as a party's hosting, reaches every participant, so only the parties it names decide its apps. An update that belongs to two apps or more is marked as between them. For example, a settlement the DEX runs against the registry's holdings is marked **between Token registry and DEX**. With the [app filter](opening.md#filtering-by-app) on, the list keeps the updates of the selected apps, so that settlement shows under either app.

### Workflow steps

When the apps list [workflow specs](../apps/workflows.md), a **Workflow** column shows the step each update was [matched to](../apps/workflows.md#matching-transactions): the workflow's title and the step's, linked to the step on the [Workflows](workflows.md) screen. As with **Choice**, the submitting participant's match decides when it holds the update, since the others see only their part of it. The column shows one of these:

| Cell | Means |
| --- | --- |
| A step | The update was matched to that step |
| **fits N**, with dashed steps | The update fits several steps, and neither conditions nor lineage tell them apart, so it is listed under each |
| none | Sandtable matched the update to no step |
| unknown | Sandtable has not matched the update yet on any unit that holds it |

**Workflow** and **Step** list only the updates matched to one workflow, or to one step of it, and they are part of the address as `?workflow=<app>/<id>&step=<step>`. Only the daemon knows an update's step, so while the network has workflow specs, the view marks what arrives as **new** and reads the list again, at most once a second.

When a unit's matching stopped at a read that failed, the view says from which offset and why. The updates after it are unknown, so the workflow filter leaves them out until **Try again** reads past them. When a workflow spec has a problem, it is left out of matching, and the view says so.

## Network automation

Most of what a local network's ledger holds is made by Splice's own apps: each validator's liveness records, rewards, and wallet housekeeping, and the DSO's rounds. **Hide network automation**, above the whole validator's update list and above **Live**, leaves those out so your own transactions stand out. It is on by default, and the hint under it says how many updates it hid. Turning it off adds `?automation=show` to the address, so a link keeps the choice.

A transaction is network automation when both of these hold:

- Every template it touches is in a Splice module, such as `Splice.Amulet:Amulet` or `Splice.Wallet.Install:WalletAppInstall`.
- Every party that witnessed it is a network party: a unit's operator party (each validator's, and the SV's) or the DSO party.

Everything else is listed. That includes a transaction one of your parties witnessed, one that touches a template of your DARs, a reassignment, and a topology update. It also includes a transaction Sandtable cannot judge, such as one witnessed by a party it does not know as a network party.

- A party's view lists everything that party witnessed and hides nothing.
- Each participant lists as witnesses only the parties it hosts, so the same transaction can be automation on one unit and not on another. On the SV, most transactions are automation, because it hosts only the SV's and the DSO's parties. **Live** hides an update only when it is automation on every unit that holds it.
- What the validators' own wallets do is automation too, such as a transfer between two validators' wallets, because those are transactions of the operator parties. Turn the switch off to see them.
- The operator parties come from the network's status. While the status cannot be read, only the DSO party is known, so less is hidden.

## Privacy

The privacy view has one cell per participant unit for each transaction, decided from what each node answers when asked:

| Cell | Means |
| --- | --- |
| sees | The node returned the transaction. The cell lists its events and the hosted parties that witnessed them, and links to the update on that unit |
| no events | The node has reached the transaction's record time on its synchronizer and holds no update with this id |
| not linked then | The transaction is older than the participant's first update on that synchronizer, so the participant connected later |
| unknown | Anything else: parked or not running, unreachable, too slow to answer, refusing the reader user, not caught up, pruned, or another error. The reason is shown |

> **Note** "No events" means the participant holds no ledger events of the transaction for the parties it hosts, and something may still have reached it. A participant whose party only fetched a contract receives that part of the transaction, confirms it, and pays traffic for it, yet has no event to show.

To open it, pick updates in an update list, across pages, and choose **Privacy view of … updates**. You can also use the **Privacy view** button of a transaction tree, a contract, or a lineage, or open its tab and add update ids by hand. It compares up to 12 transactions, and every cell can show how it was decided.

## From the command line

Every `--party` takes an alias or an id. `--app` takes an [app](../concepts/spec.md#a-network-composed-of-apps)'s id, or several separated by commas. With it, `ledger collectors --app` keeps those apps' validators, and `ledger recent --app` keeps the newest updates those apps' validators hold or their parties witnessed. `ledger recent` also answers `apps`, the apps each listed update belongs to, by update id, so an update between two apps names both.

`ledger recent --workflow <app>/<id> [--step <step>]` keeps the updates matched to that workflow or step, and when the network has workflow specs it answers `workflows`: the workflows and steps the filter offers, each listed update's steps, and how far each unit's updates are matched. `tx` answers `workflows`, each unit's steps of the update.

The command line and agents list everything by default, and `--hideAutomation` on `updates` and `ledger recent` leaves out [network automation](#network-automation). With it, `updates` answers `hiddenAutomation`, how many it left out of the page, and `ledger recent` answers `automation`, with how many of the newest it left out and the network parties it judged by.

| Screen | Command |
| --- | --- |
| Overview | `sandtable ledger collectors [--app]` |
| Updates | `sandtable updates <unit> [--party] [--after <offset>] [--before <offset>] [--limit <n>] [--hideAutomation]` |
| An update | `sandtable tx <updateId> [--unit <unit>] [--party]` |
| Active contracts | `sandtable acs <unit> [--party] [--template] [--offset] [--pageSize] [--pageToken]` |
| A contract | `sandtable contract <unit> <contractId> [--party] [--template]` |
| Lineage | `sandtable lineage <unit> <updateId> [--party]` |
| A template's types | `sandtable ledger types <templateId>` |
| Live | `sandtable ledger recent [--unit] [--party] [--template] [--workflow <app>/<id>] [--step] [--limit] [--app] [--hideAutomation]` |
| Privacy | `sandtable privacy <updateId>` |
| A unit's parties | `sandtable ledger parties <unit>` |

## Limits

- The index is in memory, so after the daemon restarts, collectors read the history again from the nodes.
- The index keeps up to 20,000 updates or 16 MB per unit instance, and drops the oldest past that. Older history is read from the node. A contract's search reads only what the index points to, and says when the contract's history is older than that.
- A search reads at most 200 updates. A contract whose template has more is searched only in part, and the page says so.
- Fields are decoded only for templates in the DARs the spec's seed names.
- Traffic cost per transaction is shown when the node reports it. The [Traffic](traffic.md) screen reads every transaction's cost from the sequencer.
