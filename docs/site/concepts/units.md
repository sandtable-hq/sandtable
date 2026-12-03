# Units

A unit is one node of the network as the spec names it. Sandtable has two unit kinds, `sv` and `validator`. A unit kind says what a node needs, such as configuration, databases, and ports, and the [layout](shared-layout.md) decides which processes run it.

## The SV

Every network has exactly one `sv` unit, the super validator. It runs upstream LocalNet's SV, unmodified:

- the global synchronizer's sequencer and mediator,
- the SV's own participant,
- the SV app, Scan, and the SV's own validator app.

Every validator connects to the SV's synchronizer, so the SV cannot be parked, taken offline, or removed.

## Validators

A `validator` unit is one participant and one Splice validator app, with two databases. Each one is a real validator, with its own participant id, its own validator app with wallet and traffic settings, token-checked Ledger API access, and a connection to the global synchronizer. Sandtable generates about 25 lines of configuration for each one, modeled on upstream's own validator roles.

When a validator joins, the SV issues it an onboarding secret, and the validator onboards with it. Sandtable keeps the secret in state and never changes it, because a changed value would make Compose recreate the container.

A validator's party hint, which names its operator party, comes from its id, so `bank-a` gets `st-banka-1`. Upstream requires the form `<organization>-<function>-<number>`. One invalid hint stops the whole shared Splice process, which is why the spec checks validator ids.

Every participant also gets two users that Sandtable needs. The first is `ledger-api-user`, upstream's admin user, which signs every admin call Sandtable makes. The second is `st-reader`, which reads as any party for the views of a whole validator. The user named after the validator, such as `bank-a`, is its validator app's wallet user.

## Ports

Each unit gets a block of 100 host ports, starting at `runtime.portBase`. The lock records which block each unit has, so endpoints are the same on every machine. The SV has block 0, and every port is published on 127.0.0.1 only.

| Offset | Endpoint | Units | Auth |
| --- | --- | --- | --- |
| +01 | Ledger API, gRPC | every unit | token |
| +02 | Admin API, gRPC | every unit | none |
| +03 | Validator app API | every unit | token |
| +75 | JSON Ledger API | every unit | token |
| +07 | Mediator Admin API, gRPC | the SV | none |
| +08 | Sequencer public API, gRPC | the SV | none |
| +09 | Sequencer Admin API, gRPC | the SV | none |
| +12 | Scan API | the SV | none |
| +14 | SV app API | the SV | token |
| +80 | Upstream's web UIs for the SV, Scan, and the SV's wallet | the SV | none |

A validator's health servers listen at +00 and +61 inside the shared process, and are not published.

With the default port base, the SV's JSON Ledger API is at `http://127.0.0.1:20075` and the next unit's at `http://127.0.0.1:20175`. `sandtable env` lists every endpoint, and the [Network screen](../ui/network.md) shows them with copy buttons and marks those with no auth.

## Auth

Every Ledger API request needs a token for a user, signed with upstream LocalNet's settings. The signing secret is upstream's public one, `unsafe`, so tokens separate users from each other but do not keep anyone out. The Admin API of every node has no auth at all and listens on 127.0.0.1 only. See [Security](../reference/security.md).

## Departed units

Removing a validator deletes its databases, onboarding secret, and port block. Its license, topology transactions, and party hostings stay on the synchronizer, because a synchronizer keeps everything it has recorded. Sandtable keeps listing it as a departed instance, so you can still read what the synchronizer says about it.

Adding a validator with the same id again creates a new instance with new keys, and the SV then lists two licenses for that name.

## Kinds the spec accepts

A network has one synchronizer, which belongs to its SV, so the spec accepts only `sv` and `validator` units. See [Limitations](../reference/limitations.md).
