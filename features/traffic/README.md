# features/traffic

Traffic on the local network (PLAN.md sections 4, 8.4, and 17, milestone M5, phase T1): the synchronizer's traffic parameters, what each transaction cost envelope by envelope, and every member's traffic over time, all read from the SV's sequencer and mediator. Exact for this network; nothing is estimated. The traffic qualification suite is `e2e/traffic/traffic.qual.ts`.

## Control API

| Route | Returns |
| --- | --- |
| `GET /api/traffic/parameters` | The synchronizer's traffic parameters from the SV sequencer's topology, the protocol version its store names, and since when. Unknown with the reason when they cannot be read |
| `POST /api/traffic/transactions/:updateId` `{ unit? }` | The transaction's envelopes as the sequencer charged them, the views on each and their informees, the participants a view went to, the size that gives each view envelope's cost, three checks, and what could not be read |
| `GET /api/traffic/members` | Every member's traffic now, by kind and unit, the daemon's samples since it started, and each participant's intervals: spent, its transactions, and the rest |
| `GET /api/traffic/prices` | MainNet's dated snapshot of fees and prices: the newer of `stacks/networks/mainnet.json` (found through `@sandtable/install`) and the person's refresh in Sandtable's home (`networks/mainnet.json`, through `@sandtable/home`), which one it is (`origin`), its age, and whether it is older than 30 days. Unknown with the reason when there is none or it does not parse; a refresh that does not parse is said in `note` while the bundled snapshot stands in |
| `POST /api/traffic/prices/refresh` | Reads MainNet's fees and prices again from the snapshot's source URL, through `readDsoTraffic` or `readScanTraffic` in `@sandtable/canton-client` (`isDsoPage` tells which), builds the snapshot with `snapshotFrom` (`shared/snapshot.ts`, which the maintainers' tool uses too), and writes it to Sandtable's home in one rename. A failed read writes nothing and answers `node-unreachable` |

The transaction route also prices the charge at that snapshot, as `mainnet`: USD and coin for the bytes as bought traffic, how many fit in the free allowance per window, and the smallest purchase (`shared/pricing.ts`). The file is read on each request, so a refresh shows at once.

The update is found through the Ledger API as Sandtable's reader, on `unit` or on each running participant unit in turn; a unit that fails is passed over, and when none that answered has it and one failed, the route answers `node-unreachable`, not `not-found`. The record time it has is the sequencing time the summary is asked for (spike F27). The verdict is the first the mediator gives from just before that time; without it, the views are unknown and the route says so. A party's hosting is read from the SV participant's topology.

The `traffic-sampler` service reads every member's traffic every 30 seconds while the sv unit runs, keeps the last 240 samples per member, and publishes `traffic/members` after each, with no data, so an open screen reads the members again.

**The rest, per participant.** With each new sample, the sampler works out the interval between the two samples before it, one sample late, so the mediator has given every verdict in it. It reads the mediator's verdicts in the interval, at most 1,000, and the sequencer's charge at each one's record time, and counts them for the participant that submitted them. Spent is the free allowance used, refill counted, plus bought traffic used; the refill is the rate times the time, rounded down once, and Canton's own rounding at each message makes the true refill smaller by under a byte per message (`TrafficConsumed.scala` at the manifest's tag). Spent is null when the earlier reading plus the refill passes the cap, because the cap may have hidden spending. The rest is spent less the transactions, null when either is unknown or the transactions were not all read.

## Screen and CLI

`/traffic` shows the parameters and the members, each with its free allowance as a meter and its samples as a sparkline. `/traffic/transactions/<updateId>?unit=` shows one transaction; the Ledger screen's update view links there with **Traffic cost**. `sandtable traffic params`, `sandtable traffic members`, and `sandtable traffic tx <updateId> [--unit]` are the same reads, and agents' tools.

## The formula

`shared/formula.ts` is a copy of the calculation the sequencer charges by. An envelope costs its size plus size × recipients × factor / 10000, rounded down; a group recipient counts as its members. An event costs the synchronizer's base event cost plus its envelopes, and up to protocol version 37 identical envelopes count once. The arithmetic is on 64-bit integers, and a product past their range is refused, as upstream does.

`sizeOf(cost, recipients, factor)` is its inverse: the one size an envelope of that cost has, or null when no size gives it. The sequencer reports each envelope's cost and the views it carries, never its size or recipients, so a size is always worked out this way, from the recipients the mediator's verdict and the parties' hosting name.

Where the formula comes from is pinned in the stack manifest's `trafficFormula`: the Canton repository and tag, and the source file with its checksum and the lines the copy follows. A stack whose formula changed is a reviewed change to this file and to the manifest.

## What T1 reads

All from the Admin API of the SV's synchronizer nodes (packages/canton-client):

| Read | Gives |
| --- | --- |
| The sequencer's topology, `synchronizer-parameters` | The traffic parameters: free allowance and its window, factor, base event cost, whether confirmation responses are free |
| `sequencer.trafficSummaries(times)` | Each event's envelopes: cost and view hashes |
| `sequencer.membersTraffic()` | Every member's traffic state |
| `mediator.verdicts({ after, limit })` | Each transaction's views: hash and informees |

## Code

```
shared/   the formula and its inverse, routes and CLI commands, response types, and the pure logic: explaining envelopes, members, times, addresses
server/   the ServerModule: reads from the SV's nodes (read.ts), the routes and the sampler (index.ts)
web/      the WebModule and the screen
```

## Tests

```sh
node --test features/traffic/**/*.test.ts
```

The first cases in `shared/formula.test.ts` are Canton's own (`EventCostCalculatorTest`, Apache-2.0, at the tag the manifest names), with the same inputs and expected costs. The rest check the inverse gives back every size. `shared/view.test.ts` covers explaining envelopes, with E23's numbers, and `server/traffic.test.ts` the routes on the testkit's fakes, with a real update to find. Experiment E23 (`e2e/experiments/e23-traffic.qual.ts`) asks a live network which envelopes carry views, what the others are, and how members' traffic moves.
