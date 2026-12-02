# Network

The Network screen shows the SV, the validators, and their links, with what each is doing, and is where you change the network. Every change becomes a plan, and nothing that interrupts or deletes runs until you approve it.

## What it shows

- **The header**: the network's name, its instance, the spec revision on disk, whether that revision is applied, and when the status was read. **Add validators** is the main action.
- **Topology**: a picture of the SV in the middle and the validators around it, each with its status and a line to the synchronizer it is linked to. Each app the network is composed of is drawn as an outline around its validators, with its name. Above it, the three shared processes, `postgres`, `canton`, and `splice`, with their status. A unit that is restarting with them shows `restarting` next to its status. Select a node or an app for its details.
- **Units**: a table of every unit with its kind, status, intent, and port block, how many have each status, and the endpoints that answer without a token.
- **Departed**: removed validators, still known to the synchronizer.
- **Memory**: what the shared processes use now, against what Docker has, and the estimate for the network as it runs.
- **On the right**: the selected unit, the plan in view, and recent plans. Below 1100 pixels wide, this column comes right after the picture.

When `sandtable.json` differs from what the network runs and no plan waits for it, a callout says so and offers **Make a plan from the spec**.

## Moving around the picture

The topology picture pans and zooms:

| To | Mouse or trackpad | Keyboard, with the picture or a node focused | Buttons at the bottom right |
| --- | --- | --- | --- |
| Zoom in or out | Pinch on a trackpad, or scroll with Control held. The point under the pointer stays where it is | `+` and `-` | **Zoom in**, **Zoom out** |
| Pan | Drag the picture | The arrow keys | |
| See the whole network | | `0` | **Fit the network** |

- Scrolling over the picture scrolls the page, as anywhere else: the picture never catches it.
- A drag that starts on a node pans and does not select it. A click without moving selects it.
- The picture shows the whole network until you zoom or pan, and fits it again when validators are added or removed. After you zoom or pan, it keeps your view until you fit it.
- Zoom goes out to half the fitted size, and in until one node and its label fill the width, at most eight times. The middle of the view stays over the network, so you cannot lose it.
- When the keyboard moves focus to a node out of view, the picture pans to show it.
- The buttons and keys glide to the new view. With reduced motion set in your system, they jump to it.

## A unit

Select a node, or a row of the table, to open its panel:

- Its status with the daemon's reason, its intent ("stopped (parked)" for a parked validator, "offline (disconnected)" for one taken offline), whether it is in the spec, the processes it runs in, its ports, instance, participant id, and operator party.
- **Change**: the actions it offers now, or why one cannot be asked for, such as a plan that is running.
- **Endpoints**, each with a copy button, and a warning on those with no auth, such as the Admin API.
- **Token**: an admin token for the unit, hidden until you choose **Show**, with the audience it is signed for. Upstream's public secret signs it.
- **Logs**: the newest 500 lines from the processes the unit runs in, filtered by level or text. Following reads them again every three seconds while the tab is visible; **Pause** stops it. Lines the daemon could not tie to the unit are marked.

## An app

An app is the validators that run it, with the parties, users, and DARs its app spec declares on them. See [A network composed of apps](../concepts/spec.md#a-network-composed-of-apps). On the picture, an app's validators sit next to each other, inside a dashed outline with the app's title outside it. A validator that belongs to no app, such as one for an app's users, has no outline.

Select the outline or the title, or focus it with Tab and press Enter, to open the app's panel. Its outline turns solid. Select it again to close the panel. The panel shows:

- **Spec**: where the app spec is, a path relative to `sandtable.json` or a URL, with a copy button. For a URL, the sha256 it is checked against, and that Sandtable only reads the download and never writes it.
- **Validators**: each validator that runs the app, with its status. Select one to open its panel. A validator the spec declares that the network has not created yet says so.
- **Parties**, **Users**, and **DARs**: what the app spec declares on its validators.

To change an app, edit its app spec and make a plan from the spec. Removing a validator from the screen is refused when it is the app's only one, and for an app spec named by URL.

Under the panel, **Endpoints on Connect** opens the [Connect screen](../apps/connect.md#the-connect-screen) at the app's validators, and **Show only this app** turns on the [app filter](opening.md#filtering-by-app) for it alone.

## The app filter

With the [app filter](opening.md#filtering-by-app) on, the picture still draws the whole network, so you see how the apps reach each other through the SV, and fades what the filter leaves out: the validators of other apps and of no app, and other apps' outlines. The SV is never faded. The **Units** and **Departed** tables list only the selected apps' validators, and say how many of the network's units that is.

## The address

The address follows what you look at, so you can share a link or open one in a new tab: `/network/units/<id>` for a unit, `/network/apps/<id>` for an app, `/network/departed/<instance id>` for a departed instance, and `/network/add` for the add form.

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
