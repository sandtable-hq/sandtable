# Plans and approvals

Every change to a network, from any source, becomes a plan: an ordered list of steps, each with a class that says what it costs. Safe steps run as soon as the plan is made. A step that interrupts nodes or deletes data waits until you approve it, and says what it interrupts or loses first.

## Step classes

| Class | Means | Examples |
| --- | --- | --- |
| safe | Adds something and interrupts nothing | Start the network, add a party or user, upload a DAR, take a validator offline or bring it online |
| disruptive | Interrupts nodes, loses no data | Add, park, or bring back a validator, which restarts the shared processes. Stop the network |
| destructive | Loses data | Remove a validator, which drops its databases with its ledger data and keys |

What a change costs depends on the layout, so the layout classifies it. In the [shared layout](shared-layout.md), every change to the set of nodes restarts the shared processes, and a plan says which processes restart and how long to expect.

## Where plans come from

- **The UI and the CLI.** Adding a validator, parking, bringing back, or removing one writes the change into `sandtable.json` and returns the plan for the new revision. `sandtable up` and `down` change every unit's run intent.
- **A hand edit.** Editing `sandtable.json` does nothing until you ask: `sandtable plan`, or the Network screen's offer to plan from the spec. The daemon does not watch the file.
- **Sandtable itself.** When a shared process crashes while the network should run, Sandtable restarts it with a plan you can see, a bounded number of times.

One plan applies every change that has not run yet. If a plan is waiting when you ask for another change, the new plan replaces it and carries both, so the shared processes restart once.

## Approving

An approval names exact steps of a plan, by their ids, for the exact [spec revision](spec.md#revisions) the plan was made for:

```json
{
  "specRevision": "1a8a9e2ca1fb25f666cdd15f8d40b0ddf604eb9643936248ce1511b5248917b4",
  "steps": ["apply-1/shared:restart-hosts"]
}
```

- **A plan made for an older revision cannot be approved.** If `sandtable.json` changed after the plan was made, make a new plan.
- **A plan that deletes data is approved as a whole.** The approval must name every waiting step up to and including the last one that deletes, so a removal can never stop half done at a step nobody approved.
- **The UI asks for more for a destructive plan.** The approval dialog lists the steps and the revision, and a plan with a destructive step needs a box ticked first.
- **The CLI asks you to name destructive steps.** `sandtable approve <plan>` without step ids approves only the disruptive steps that wait. A plan with steps that delete data, or with uncertain steps, is approved by naming them, or with `--approve-destructive`. The CLI prints the command that does it.

Every approval is written to the journal with the step, the unit instance, and the revision.

## Running

Each step is probe, act, probe: it first asks the system whether its effect is already there, then acts, then checks. That is what makes a plan safe to resume after a crash: Sandtable asks the system again instead of trusting what it wrote down.

| Plan state | Means |
| --- | --- |
| `awaiting-approval` | A step waits for your approval, or for your decision on an uncertain step |
| `running` | Steps are running |
| `done` | Every step is done |
| `failed` | A step failed. The plan says which and why |
| `cancelled` | You cancelled it, or a newer plan replaced it |

A step is `pending`, `awaiting-approval`, `running`, `done`, `failed`, `uncertain`, or `cancelled`.

## Uncertain steps

A step that was interrupted, and whose effect cannot be probed, ends `uncertain`. Sandtable never runs it again by itself. You decide:

- **rerun**: run it again.
- **mark-done**: you checked that its effect is there; record it as done and go on.
- **reset**: forget what state recorded about the step's unit and its seed entries, and cancel the plan, so the next plan applies the unit's seed from the start.

From the command line: `sandtable decide <plan> <step> rerun|mark-done|reset`.

## Cancelling

Cancelling stops a plan after the step that is running.

- A restart of the shared processes that has started is not aborted, because Compose stopped halfway leaves them half recreated. The plan stops once the restart finishes.
- A removal that has started deleting is carried to completion. It cannot be cancelled.
- The plan's changes stay in `sandtable.json`, except a removal: cancelling one puts the validator back in the spec, if the spec has not changed since.

Stopping the network goes ahead of whatever is waiting.

## What Sandtable guarantees

For every spec revision, Sandtable either brings the network to match it, or stops with every unfinished step visible as pending, failed, uncertain, or awaiting approval. It starts no destructive step without a recorded approval for that step and revision, and it finishes every destructive step it has started. After a crash it resumes from its journal and from what the system says.

It does not guarantee that the spec and the network always match. Operations take time, and they can fail.
