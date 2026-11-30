# e2e

Everything that runs against a real network.

## Qualification suites

One suite per capability. A stack is qualified for a capability only when its suite passes. Results are written to `stacks/<stack-id>.qualification.json`.

| Suite | Proves |
| --- | --- |
| `lifecycle` | `minimal` comes up. Validators are added in one plan with one restart. One is parked and brought back, one is removed and re-added under the same id. An invalid node is rolled back |
| `recovery` | The daemon is killed during a change, a shared host is killed, Docker is restarted. The network converges with no duplicates. From M2 it also kills the daemon during seeding |
| `ledger` | Parties, a DAR, a two-party workflow. Each party's and validator's view is as expected. The same transaction is matched across validators |
| `permissions` | Submitting without act-as is refused. Reading without read-as is refused. Granting and revoking change the outcome |
| `privacy` | With a two-party workflow between two validators, an uninvolved third participant shows "no events", and "unknown" while it is stopped. A case with a fetch-only informee is included |
| `multiSync` | A second synchronizer is added, two validators link to it, a contract is created there and reassigned |
| `traffic` | Paid cost is present, member totals move by at least that, a top-up happens when configured |

These need Docker and several gigabytes of memory. They are kept out of the default test run.

## Spike scripts

`spike/` holds the experiment scripts for the experiments named in PLAN.md, so that every finding in `docs/spike-findings.md` can be re-run.

Owned by workstream H.
