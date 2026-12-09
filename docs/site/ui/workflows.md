# Workflows

The Workflows screen draws each app's workflows from its [workflow specs](../apps/workflows.md). A workflow is the designed steps of a process, such as a delivery versus payment. The board shows each step's transaction, the role that submits it, the roles expected to see it, and the contracts it takes in disclosed. The screen reads files only, so it works before the network is up.

## Choosing a workflow

When the network lists more than one workflow, the top of the screen shows each as a card, grouped by the app whose spec lists it. A card shows the workflow's title and what it is for, its roles' colors, and how many roles, steps, and outcomes it has, with a warning when its file has problems. The chosen workflow's card is outlined in the accent color. Each card is a link, so a workflow opens in a new tab like any page. With the [app filter](opening.md#filtering-by-app) on, the screen keeps the workflows of the selected apps.

## Addresses

| Path | Shows |
| --- | --- |
| `/workflows` | The first workflow of the first app that lists one |
| `/workflows/<app>/<id>[?step=<step>]` | One workflow, with the step `step` in the details. Without it, the details show the first step |

## The board

The board reads from left to right, from the start mark to the outcomes. Each step is a card:

- **The bar** at the left is in the color of the role that acts. Every role keeps its color on the board, in the details, and in the matrix, and its name is always written next to it.
- **The mark** next to the title says what the step does: a plus for a step that creates a contract, a bolt for one that exercises a choice.
- **Under the title** is what it does in monospace: the template it creates, or the choice it exercises.
- **At the bottom** are the role that acts, and the party it is pinned to, if any. Then come the counts: an eye for how many roles are expected to see it, a contract with an arrow for the contracts it takes in disclosed, a filter for the conditions a transaction must meet to be the step, and last, the workflow mark for its legs, with a chevron. Hover a count to see what it counts, such as "3 legs in this step's transaction". A screen reader reads the counts with the step's name.

### Legs

A step's transaction can do more than its own action. Inside `Trade_Settle` of a delivery versus payment, for example, the venue executes two allocations: the USD leg and the bond leg. Each sub-action is a leg, and each has its own witnesses: the cash registry sees the USD leg and nothing of the bond leg. The workflow spec lists them under the step's [`inside`](../apps/workflows.md#steps-and-outcomes).

The legs count at a card's bottom right, with its chevron, is a button. Choosing it, or pressing Enter on it, opens the card. The card grows wider and taller and says what the step does in words, such as "exercises Trade_Settle". Under that, the legs hang from the step's action as a tree. Each leg shows:

- **Its mark and title**: a plus for a leg that creates a contract, a bolt for one that exercises a choice, in the color of the role that acts.
- **What it does**: "exercises Allocation_ExecuteTransfer", or "creates" and the template a leg creates. When the leg acts as a role other than the step's, the line ends with "as" and that role, in its color, such as "exercises DepositGate_Check as Vault admin". That role submits nothing: the step's actor submits the whole transaction, and the leg runs on the authority the other role gave by signing a contract the transaction exercises a choice on.
- **Who sees it**: an eye and a dot in the color of each role expected to see the leg.

Hover a leg to read all of it in a sentence. The legs count closes the card again, and its chevron points up while the card is open. **Show all legs**, at the top right of the board, opens every card at once, and **Hide legs** there closes them all. Opening a card lays the board out again around it.

An outcome, where a run ends, is a pill: green with a check for success, gray with a flag for any other ending. A dashed link leads to an outcome that is not a success, such as releasing an allocation.

The board pans and zooms like the network picture: drag to move it, pinch or scroll with Control to zoom, or use the buttons at its bottom right. With the board or a step focused, plus and minus zoom, the arrow keys pan, and 0 fits the whole workflow.

## A step's details

Select a step on the board, or a column of the matrix, to see it under the board:

- **Acts**: the role that submits the step's transaction.
- **Creates** or **Exercises**: the template, or the choice and the template or interface it is on, by package name.
- **Only when**: the conditions a transaction must meet to be this step, when another step takes the same action: a field, where it is read, and the values it may have.
- **Disclosed**: each contract the command takes in disclosed, and the app whose API serves it.
- **Expected to see it**: the roles the spec expects among the transaction's stakeholders and witnesses.
- **Legs**: what happens inside the step's action, in the same transaction. Each leg is a block edged in the color of the role that acts. It has its title, then a sentence that says whether it creates or exercises, what, and the role it acts as: the choice and the template or interface it is on, or the template it creates. Under that come **Only when**, the leg's conditions, if it has any, **Authority**, when the leg acts as a role other than the step's, which says where that role's authority comes from, **Seen by**, the roles expected to see it, and **Disclosed**, its disclosed contracts. A settlement's legs show which registry sees which leg.
- **Reached by**: for an outcome, the transactions or the deadline that end a run there.
- **Next**: the steps that can come after it. Choose one to go to it.
- **On the ledger**: **Transactions of this step** opens the Ledger's [Live view](ledger.md#workflow-steps) with the transactions Sandtable matched to the step. An outcome reached only by a deadline has none.

**Transactions**, at the top of the board, opens the Live view with every transaction Sandtable matched to a step of the workflow. Each step tag in the Live view links back to its step here.
## Who sees what

The matrix has a row per role and a column per step. A step with legs has a column for its root action, named after its choice or template, and one for each leg, grouped under its title. The root action's column covers the whole transaction: who submits it, and who is expected to see any part of it. A workflow with more than four columns gets the matrix full width, under the step's details. A filled dot marks the role that acts, a ring marks a role expected to see the column, and a dash marks one that does not. This is what the spec expects, and it says which participant should hold which part of each transaction.

## Problems

When a workflow spec cannot be read, breaks a rule of the format, or names a template, interface, or choice that the network's DARs don't have, the screen lists the problem above the board, with its file and its path in the file. A spec that breaks a rule is not drawn until it is fixed. A spec with a name the DARs don't have is still drawn, and its problem says which names the DARs have that come closest.

Sandtable checks names against the DARs the spec's seed names, read with the stack's Daml-LF protos. Until the daemon has copied those protos from the stack's `canton` image, which it does the first time it uses the Admin API, the screen says that the names are not checked yet, and calls none of them missing.

**Read again** reads the specs again, after you or an agent change one.

## From the command line

| Screen | Command |
| --- | --- |
| The specs and their problems | `sandtable workflows check` |
| One workflow | `sandtable workflows read <app> <id>` |

Agents call the same as `workflows_check` and `workflows_read`. `sandtable check` also checks the specs' files and rules, without the daemon.
