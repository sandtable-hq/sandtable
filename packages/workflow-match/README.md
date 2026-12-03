# @sandtable/workflow-match

Matches the network's transactions to the steps of workflow specs (PLAN.md milestone W, phase W2, decision 47). It is pure: the caller reads the updates and passes them in, so it is tested without a node. The Ledger feature uses it to label updates and filter the Live view, and the Workflows feature uses `matchableStep` to link a step to its transactions. It depends on `@sandtable/model` only.

| Export | What it does |
| --- | --- |
| `compileMatcher(workflows)` | Turns resolved workflows into targets: one per step with an action, one per transaction in an outcome's `reachedBy`, and the legs of each step |
| `matchUpdate(matcher, update, nameOf, memory)` | Matches one update on one participant's view and remembers what its matched events created |
| `newPass()`, `advancePass(pass, headers, input)` | Goes through a participant's update headers, oldest first, from where the pass last stopped, reading only candidates |
| `candidateFilter(matcher, packages)` | Which headers can match: those that touch a template a workflow names, or one that implements an interface it names, from the DARs' packages |
| `matchableStep(step)` | Whether a transaction can be matched to a step: one with an action, or an outcome that a transaction reaches |
| `fieldAt(value, path)` | A field through records, as conditions read it |

## How an update is matched

1. Each root event, one that no other exercise in the view caused, is compared with each target's action: a create of its template, or an exercise of its choice on its template or through its interface. Packages are compared by name through `nameOf`, the participant's package list, so every version of a package matches.
2. Targets whose conditions (`where`) the event does not meet are left out. A condition that reads a contract the pass never saw created does not count against the target.
3. When more than one target is left and the event exercises a contract the pass saw a step create, only the targets whose `previous` steps include that step are kept.
4. One target left is the match. Several left: the event is unplaced, and every one of them is in its `refs`.

The events a placed root caused are compared with its step's legs in the same way. Each contract a matched root's transaction created is remembered with its steps, in `MatchMemory`, which is how later steps are placed by lineage.

## Guarantees

- **Unknown is not unmatched.** When a read fails, `advancePass` stops at that header and records the reason in `stopped`. `through` stays at the last header it finished, so the caller can tell an update matched to nothing from one not read yet, and the next call starts at the failed header again.
- **No guessing.** An event that fits several steps is reported under each with `refs.length > 1`, never assigned to one.
- **Candidates are a superset.** Without the DARs' packages, every transaction is a candidate: slower, never a missed match.
