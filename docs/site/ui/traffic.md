# Traffic

Every message a participant sends to the synchronizer costs traffic, counted in bytes. The Traffic screen shows what the synchronizer charges, as the SV's sequencer counts it. It covers the parameters the synchronizer charges by, what each transaction cost envelope by envelope, and each member's traffic over time. A local network runs the same sequencer code as MainNet, so the numbers are exact for this network. The screen only reads from the nodes.

It has two tabs: **Members** and **A transaction**.

## Addresses

| Path | Shows |
| --- | --- |
| `/traffic` | The synchronizer's traffic parameters, and every member's traffic |
| `/traffic/transactions/<updateId>[?unit=<unit>]` | What one transaction cost. `unit` is the unit to read the update from. Without it, Sandtable asks every participant |

## What is charged, and who pays

The participant that submits a transaction sends a confirmation request to the synchronizer and pays for it. The request is a set of envelopes. Each view of the transaction has one, which goes to the participants that host the view's informees, and a few more carry no view, such as the mediator's informee message. Each envelope costs:

```text
size + floor(size × recipients × factor / 10000)
```

Here `size` is the envelope's bytes, `recipients` is the number of participants (and mediators) it goes to, and `factor` is the synchronizer's scaling factor. The transaction costs the base event cost plus the cost of its envelopes. On a local network the factor is 4, so each recipient adds 0.04% of an envelope's size, and an envelope under 2,500 bytes sent to one participant costs exactly its size.

A participant's confirmation responses are free when the synchronizer's parameters say so, as Splice's do. ACS commitments, topology changes, and automation such as reward collection also cost traffic. They aren't your own transactions, and the members' table shows them only as spent traffic.

Each member spends its free allowance, which refills over a window, before the traffic it bought. The SV's participant and mediator have unlimited traffic.

## Members

**Parameters** lists the traffic parameters in the synchronizer's topology. They are the free allowance and the window it refills over, the scaling factor, the base event cost, whether confirmation responses are free, whether limits are enforced, and the protocol version.

**Members** lists every participant and mediator on the synchronizer with its unit, the free allowance it has left, the traffic it bought, and how much of that it used. **Free allowance over time** plots the samples the daemon takes every 30 seconds while the network runs, over the last two hours. Hover over a point to see its time and value. The sequencer reports all members as of a single time, so each reading is the member's balance at that time rather than the cost of its last message.

**Not from its transactions** is what a participant spent per minute beyond its transactions, on ACS commitments, topology changes, and its other messages to the synchronizer. Hover over it to see what was spent and how much of that its transactions took. For the interval between two samples:

- **Spent** is the free allowance the participant used, counting what refilled in between, plus the bought traffic it used. The allowance refills at a fixed rate that is rounded down at each message, so this is exact to within one byte per message.
- **Its transactions** are the confirmation requests that the mediator's verdicts show it submitted in the interval, each at what the sequencer charged for it. They include the network's own automation, such as reward collection, which the participant submits like any other transaction.
- **The rest** is what was spent minus its transactions.

The allowance stops refilling at its cap, so a full allowance hides what was spent, and spending is known only for the time the allowance cannot have been full. An idle participant usually has a full allowance, which leaves its rest unknown much of the time. The column shows how much of the sampled time the known part covers. Sandtable works out each interval one sample late, so that the mediator has given every verdict in it by then.

## A transaction

Open it from an update on the Ledger screen with **Traffic cost**, or enter an update id on the tab. It shows:

- **Charged**: what the sequencer charged the submitting participant, which is the transaction's paid traffic cost.
- **To**: the submitting participant's unit.
- Three checks: that the envelopes add up to the charge, that every view the mediator saw is on exactly one envelope, and that every view envelope's cost has a size for its recipients.
- **Envelopes**: for each envelope, what it carries, the informees of its views, the participants it went to, its cost, and the size that gives that cost, with the reading part next to it.

The sequencer reports each envelope's cost and the views it carries, but not its size or recipients. Sandtable takes the views' informees from the SV mediator's verdict, the participants from the parties' hosting, and the size from the formula above. The informees can include the submitting participant's own admin party, which has the participant's id and is hosted by that participant. At the sizes a local network sees, the reading part is only a few bytes, so one cost can fit more than one count of recipients. The size shown is the one for the participants that host the informees.

When something could not be read, such as the mediator's verdict, the page says what and why, and leaves out only what depends on it.

**At MainNet's prices** shows what the charge comes to at MainNet's fees and prices. It gives the cost of those bytes as bought traffic in USD and Canton Coin, how many such transactions the free allowance covers each window before a participant pays for any, and the cost of the smallest traffic purchase. It prices the bytes this network charged, without projecting the transaction to MainNet, where it would also go to more mediators and so cost more.

## MainNet's prices

The **MainNet's prices** card on the Members tab shows Sandtable's dated snapshot of MainNet's traffic fees and prices. One comes with each version of Sandtable, and you can [refresh it](#refreshing-the-prices) yourself:

- When it was read, and the URL it was read from or, for a snapshot entered by hand, its source. A warning appears once it is older than 30 days.
- Where it is kept: in this version of Sandtable, or in Sandtable's home from your refresh.
- The price of bought traffic per MB, in USD and Canton Coin. This is the open mining round's traffic price when the round sets one, and the extra traffic price otherwise.
- The coin price, the free allowance per participant, the smallest purchase, the scaling factor, and the number of SVs.
- The values MainNet doesn't publish: the base event cost, whether confirmation responses are free, and the protocol version. Sandtable takes them to be what Splice's SV app sets and marks them as assumed.

Pricing works out as:

```text
USD  = bytes / 1,000,000 × price per MB
coin = USD / coin price
```

Without a snapshot, the card says so and why.

### Refreshing the prices

MainNet's prices change with every mining round, so the snapshot that comes with Sandtable grows old between releases. Choose **Refresh prices** on the card, or run:

```sh
sandtable traffic refresh
```

Sandtable reads MainNet's fees and prices again from the address the snapshot was read from, which for MainNet is the Global Synchronizer Foundation's public copy of a Scan's DSO info. It makes one GET request and sends nothing else. It keeps the result in Sandtable's home, `~/Sandtable/networks/mainnet.json` or under `SANDTABLE_HOME`, so every network you run uses it. If the read fails, nothing is written and the prices stay as they were.

Sandtable uses whichever is newer, your refresh or the snapshot that comes with it, so installing a newer version never leaves you with older prices. If your refreshed file can't be read, the card says so and uses the one that comes with Sandtable. To go back to that one, delete the file.

### Keeping the bundled snapshot current

The snapshot that comes with Sandtable, `stacks/networks/mainnet.json`, changes through review like any other file. MainNet's Scans answer only allowlisted addresses, so a maintainer refreshes it from the Global Synchronizer Foundation's public copy of a Scan's DSO info:

```sh
npm run traffic:snapshot -- --dso https://docs.global.canton.network.sync.global/dso
```

From an allowlisted address, or for another network, the tool can read a Scan directly:

```sh
npm run traffic:snapshot -- --scan <url>
```

The tool makes a single GET request, to the `--dso` URL as written or to `<url>/api/scan/v1/dso`. It takes the fees in effect now from AmuletRules' schedule of changes and the prices from the latest mining round. It then writes `stacks/networks/mainnet.json` with the URL it read as the source, and prints what changed. The assumptions already in the file carry over, so a value a maintainer entered by hand stays. With `--dry-run`, it prints the changes without writing them. The file can also be written by hand, with `source` saying where the numbers come from.

## From the command line

| Screen | Command |
| --- | --- |
| Parameters | `sandtable traffic params` |
| MainNet's prices | `sandtable traffic prices`, and `sandtable traffic refresh` to read them again |
| Members | `sandtable traffic members` |
| A transaction | `sandtable traffic tx <updateId> [--unit <unit>]` |

Agents have the same commands as tools, and `traffic refresh` only with operate access. `sandtable traffic tx` also returns `mainnet`, the charge priced at MainNet's snapshot, which is null when there is no snapshot.

`sandtable traffic members` also returns `intervals`. For each participant, it lists every interval with what the participant spent, its transactions and their bytes, and the rest, and says why when some of its transactions are not counted.

## Not yet

- A transaction projected to MainNet: its recipients and sizes recomputed for MainNet's mediators and SVs.
- Workloads: a mix of transactions per day, priced, with the free allowance and top-ups.
