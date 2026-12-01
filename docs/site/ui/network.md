# Network

The Network screen shows the SV, the validators, and their links, with what each is doing, and is where you change the network. Every change becomes a plan, and nothing that interrupts or deletes runs until you approve it.

## What it shows

- **The header**: the network's name, its instance, the spec revision on disk, whether that revision is applied, and when the status was read. **Add validators** is the main action.
- **Topology**: a picture of the SV in the middle and the validators around it, each with its status and a line to the synchronizer it is linked to. Above it, the three shared processes, `postgres`, `canton`, and `splice`, with their status. A unit that is restarting with them shows `restarting` next to its status. Select a node for its details.
- **Units**: a table of every unit with its kind, status, intent, and port block, how many have each status, and the endpoints that answer without a token.
- **Departed**: removed validators, still known to the synchronizer.
- **Memory**: what the shared processes use now, against what Docker has, and the estimate for the network as it runs.
- **On the right**: the selected unit, the plan in view, and recent plans. Below 1100 pixels wide, this column comes right after the picture.

When `sandtable.json` differs from what the network runs and no plan waits for it, a callout says so and offers **Make a plan from the spec**.

## A unit

Select a node, or a row of the table, to open its panel:

- Its status with the daemon's reason, its intent ("stopped (parked)" for a parked validator, "offline (disconnected)" for one taken offline), whether it is in the spec, the processes it runs in, its ports, instance, participant id, and operator party.
- **Change**: the actions it offers now, or why one cannot be asked for, such as a plan that is running.
- **Endpoints**, each with a copy button, and a warning on those with no auth, such as the Admin API.
- **Token**: an admin token for the unit, hidden until you choose **Show**, with the audience it is signed for. Upstream's public secret signs it.
- **Logs**: the newest 500 lines from the processes the unit runs in, filtered by level or text. Following reads them again every three seconds while the tab is visible; **Pause** stops it. Lines the daemon could not tie to the unit are marked.

The address follows what you look at, so you can share a link or open one in a new tab: `/network/units/<id>` for a unit, `/network/departed/<instance id>` for a departed instance, and `/network/add` for the add form.

## Changing the network

| Action | Offered for | What it does | Costs |
| --- | --- | --- | --- |
| **Add validators** | The network | Issues an onboarding secret from the SV for each new validator, creates its databases, and restarts the shared processes with the new configuration | One restart for all of them. Every node is away for one to two minutes. Data is kept |
| **Park** | A running or offline validator | Leaves it out of the running configuration. Its databases, onboarding secret, and port block are kept | One restart |
| **Bring back** | A parked validator | Puts it back, with the same identity | One restart |
| **Take offline** | A running validator | Disconnects its participant from its synchronizers. No restart | It stops seeing and confirming transactions, and its apps get errors, until it is online again. Transactions that need its parties do not complete meanwhile |
| **Bring online** | An offline validator | Connects its participant again | Nothing |
| **Remove** | A validator | Restarts the shared processes without it, then drops its two databases and forgets its onboarding secret and port block | Deletes its ledger data and keys. Its license, topology transactions, and party hostings stay on the synchronizer |

Each action opens a dialog that says what it will do, interrupt, lose, and keep, before it asks for anything.

**Add validators** takes one or more ids, separated by spaces or commas, and checks each against the naming rules, the network, and validators a waiting plan already adds. It shows the memory estimate after the change, against what Docker has: 4200 MiB for the SV and the shared processes, plus 300 MiB per running validator.

## Plans

When you ask for a change, the screen sends it with the spec revision it was showing. The daemon writes it into `sandtable.json` and returns a plan, which opens on the right. If another plan was waiting, the new one replaces it and carries every change that has not run.

1. **Review.** The plan lists its steps, with the class of each, what each interrupts or loses, the restart with its expected time, and the memory estimate.
2. **Approve.** **Review and approve** opens a dialog that lists exactly the step ids it approves and the spec revision they belong to. A plan with a destructive step needs a box ticked first: "I understand that what the destructive steps list is deleted, and cannot be brought back."
3. **Follow.** While it runs, the panel shows how many steps ended, the step that runs with how long it has run and what it waits for (such as "waiting for Scan, the SV's validator app"), and, during the restart, a clock against the expected time. Failed and uncertain steps are named with their reasons.
4. **Cancel.** **Cancel plan** says what stops, what finishes anyway, and what happens to the change in `sandtable.json` before it cancels.

A plan made for an older revision cannot be approved. The screen offers a plan from the spec instead.

Taking a validator offline and bringing it online make plans too, but every step is safe, so they run as soon as you confirm.

## From the command line

| Screen | Command |
| --- | --- |
| Add validators | `sandtable add <ids>` |
| Park, Bring back, Remove | `sandtable park <id>`, `sandtable resume <id>`, `sandtable remove <id>` |
| Take offline, Bring online | `sandtable offline <id> --confirm`, `sandtable online <id>` |
| Approve, cancel | `sandtable approve <plan>`, `sandtable cancel <plan>` |
| Make a plan from the spec | `sandtable plan` |
| Logs, token, endpoints | `sandtable logs <id>`, `sandtable env`, `sandtable token`. The [Connect screen](../apps/connect.md#the-connect-screen) shows every unit's values for your application |
| Memory estimate | `sandtable estimate [validators]` |
