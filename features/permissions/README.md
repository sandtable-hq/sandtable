# features/permissions

Ledger users and their rights on each validator (PLAN.md section 1, item 4, and milestone M3: "Rights management, with denied cases shown as such"). In the shared layout every Ledger API request carries a token for one user, and the participant allows only what that user's rights allow (PLAN.md section 6.6). This feature shows those users and rights, changes them, and asks the node what a user is allowed and refused.

Nothing here writes the spec by itself. A user made here is shown as not in the spec, with one action that adds it (PLAN.md section 7.6).

## Control API

Every route is under `/api/permissions` and declared once in `shared/routes.ts`. Request bodies are checked by the schemas in `shared/requests.ts`.

| Route | What it does |
| --- | --- |
| `GET /api/permissions/users` | Users of every validator with their rights, whether the spec has each user and each right, and the rights the spec declares that the node lacks. Query `unit` keeps one validator |
| `POST /api/permissions/users` | Creates a user with any rights, or grants the rights it lacks to one that exists |
| `POST /api/permissions/grant` | Grants rights to a user |
| `POST /api/permissions/revoke` | Without `confirm`, says what would stop working and revokes nothing. With `confirm: true`, revokes |
| `POST /api/permissions/users/delete` | Without `confirm`, says what would stop working and deletes nothing. With `confirm: true`, deletes the user and its rights |
| `POST /api/permissions/check` | Whether a user can act, read, or execute as a party, or administer the participant, and which right allows it. With `prove: true`, also reads as the user |
| `GET /api/permissions/parties` | For each party, which users of each validator can act, read, or execute as it, and through which right. Query `party` (alias or id) keeps one party, `unit` the parties hosted on one validator |
| `POST /api/permissions/adopt` | Adds a user to the spec's seed with the parties its rights name, or previews it with `preview` |

Every route reads and changes nodes as `ledger-api-user`, the admin user upstream makes on every participant, except the proof of `check`, which uses the checked user's own token.

Rights are written as text: `actAs:alice`, `readAs:alice::1220…`, `executeAs:bob`, `actAsAnyParty`, `readAsAnyParty`, `executeAsAnyParty`, `participantAdmin`, `identityProviderAdmin`. Hyphens and upstream's names work too: `act-as:alice`, `CanReadAs:bob`, `participant-admin`. A party right names an alias, resolved on the validator the request is about, or a party id. An alias resolves the way the seed finds a party (PLAN.md section 7.5): the id state recorded for it, then a local party whose hint is the alias.

The event topic `permissions/users` carries `{ unit, userId }` after a user is created, its rights change, or it is deleted. The screen also refreshes on the deploy feature's `deploy/users` and `deploy/parties` topics, named by string.

## CLI

`shared/cli.ts` describes the commands. Positional words fill the arguments in the order written there, and every argument can also be given as `--<name> <value>`.

```sh
sandtable users [--unit bank-a]
sandtable user create alice-app --on bank-a --rights actAs:alice,readAs:bob
sandtable grant alice-app readAs:bob --on bank-a
sandtable revoke alice-app actAs:alice --on bank-a                   # says what stops working, revokes nothing
sandtable revoke alice-app actAs:alice --on bank-a --confirm         # revokes
sandtable user delete alice-app --on bank-a                          # says what stops working, deletes nothing
sandtable user delete alice-app --on bank-a --confirm                # deletes
sandtable can alice-app act-as alice --on bank-a --prove
sandtable party access alice
sandtable user adopt alice-app --on bank-a --preview
```

## Screen

`/permissions` has three tabs.

- **Users and rights.** One card per validator. Each user's rights are chips: green with a dot when the spec declares the right, plain when it does not, dashed with a ring when the spec declares it and the node does not have it. A legend above the cards says so. Sandtable's own users are marked, with why Sandtable needs them. "Grant" opens a form that says what the user will be able to do before it runs. The × on a chip asks the daemon what would stop working, shows it, and revokes only after you confirm. A user not in the spec has "Add to spec", which shows the exact changes first. "Delete" asks the daemon what would stop working, shows it, and deletes the user only after you confirm; it is not offered for the users below that are never deleted. "Create user" in the page header opens a dialog that creates users.
- **Parties.** For each party, one table grouped by validator: the users that can act, read, or execute as it, and the right that allows it. A validator that could not be read is shown as unknown for every party.
- **Try as user.** Choose a validator, a user, and what to ask. The answer is allowed, denied, or unknown, with the right that allows it or the reason none does. With "prove", the node is asked with the user's own token and its answer is shown step by step, a refusal as denied with the node's error code.

## What a right allows

From "Access Tokens and Rights" (docs.canton.network, `/appdev/deep-dives/authorization`) and the JSON Ledger API reference for `/v2/users/{id}/rights`, read on 2026-11-30:

| Right | Allows |
| --- | --- |
| `CanReadAs(p)` | Reading what `p` can see |
| `CanActAs(p)` | The same as `CanReadAs(p)`, and submitting commands as `p`. It also contains `CanExecuteAs(p)` |
| `CanExecuteAs(p)` | Preparing and executing submissions as `p`, without reading |
| `CanReadAsAnyParty`, `CanExecuteAsAnyParty` | The same, for every party on the participant |
| `CanActAsAnyParty` | Authorizing commands as any party on the participant |
| `ParticipantAdmin` | Managing users, rights, parties, and packages. It does not let a user act or read as a party |
| `IdentityProviderAdmin` | Managing the users and parties of the user's identity provider |

`shared/rights.ts` encodes this. Every answer says why a right allows something: the user holds it, the documents say a right it holds includes it, or Sandtable assumes so. The documents do not say whether `CanActAsAnyParty` includes reading and executing as any party, as `CanActAs(p)` does for one party. Sandtable assumes it does and marks such answers "assumed". A proof read settles it on a real node.

## Denied, unknown, and the proof

`check` answers from the user's rights as the node reports them:

- **allowed** when a right allows it, naming the right.
- **denied** when no right does, or when the node says the user does not exist (`USER_NOT_FOUND`).
- **unknown** when the rights could not be read, with the node's reason and code. A failed read is never reported as denied or as an empty answer.

With `prove`, it then reads with the user's own token. Each read changes nothing:

| Asked | Read | A pass shows |
| --- | --- | --- |
| any | The ledger end, which every user the node knows may read | The node accepts the user's token |
| read-as or act-as a party | A page of updates for that party, from the ledger end | The node lets the user read as the party. For act-as, that is the reading act-as includes: acting is checked only when a command is submitted, which is not harmless, so it is not tried |
| read-as or act-as any party | A page of updates for every party, from the ledger end | The node lets the user read as any party |
| participant admin, identity provider admin | The list of users | The user has one of the two: listing users needs either |
| execute-as | Nothing beyond the ledger end | Execute-as does not include reading, and executing a prepared transaction is not harmless |

A read the node refuses for the user is **denied**, with the node's error code and message. Anything else that fails, such as a timeout, is **unknown**. Each step also says what the rights expect, and the answer flags a step where the node disagrees.

## Sandtable's own users

`ledger-api-user` and `st-reader` (`SANDTABLE_USERS` in the model) are marked as Sandtable's own. `ledger-api-user` signs every admin call Sandtable makes; `st-reader` reads as any party for the participant-wide views. Revoking their rights or deleting them is refused here, whatever is asked, and they cannot be added to the spec. Granting them more rights is allowed.

The user named after the validator, such as `bank-a` on `bank-a`, is the validator app's wallet user (`validator-wallet-users` in `units/validator`'s configuration). Deleting it is refused too, because the validator's wallet signs in as it. Its rights can be revoked, as before.

## Deleting a user

`DELETE /v2/users/{user-id}` in the JSON Ledger API reference (docs.canton.network, version 3.7) deletes a user and all its rights. Deleting is probe, act, probe: the handler reads the user and its rights, deletes it, and reads the users again. Without `confirm` it deletes nothing and answers with what stops working: every request with the user's token, and each ability its rights gave it, one sentence each. It also says that the rights go with the user, that a primary party is no longer set (the party stays), and, for a user the spec's seed declares, that a network made from the spec has it again but this network does not create it again by itself, because its seed records the user as applied. A user deleted by someone else meanwhile counts as deleted. A user the node does not have is answered with nothing to delete; a node that cannot be asked is an error, never a user that does not exist.

## Revoking

Revoking removes access, so it is stated before it runs (AGENTS.md, Correctness). A revoke without `confirm` answers with what would stop working, one sentence per thing the user can no longer do, worked out from the rights it keeps: revoking `CanReadAs(alice)` from a user that also holds `CanActAs(alice)` stops nothing, and the answer says so. The screen shows that answer and revokes only after it is confirmed. When the spec's seed declares the right, the answer says that a network made from the spec has it again.

## In the spec, and adding to it

A user is in the spec when the spec's seed declares its id on its validator. A right is in the spec when that entry lists it, with the alias resolved on the validator. Rights the entry lists that the node does not have are shown separately, and users the spec declares that the node does not have are listed under their validator.

"Add to spec" turns a user into the model's `adopt-user` change, preceded by `adopt-party` for each party its rights or its primary party name that the spec does not have yet, and hands them to the network service, which writes the spec and answers with the plan. It refuses users the spec cannot express: rights naming a party hosted on another validator, `IdentityProviderAdmin`, Sandtable's own users, and parties that are a validator's operator party or whose alias the spec uses elsewhere. The user's primary party goes into the entry as an alias (the seed's `primaryParty`) when the spec can hold that party; otherwise it is left out and the answer says why.

For a user the spec already has, the change carries only what its entry lacks: rights granted since, and a primary party the entry does not name. The network service merges them into the entry, each right once. The screen shows such a user as in the spec with "Add the rest to spec".

## How this relates to the deploy feature's users

The deploy feature (`features/deploy`) covers what seeding needs in M2. Its `user add` creates a user with act-as and read-as rights, and allocating a party there grants `ledger-api-user` act-as for it, so the command form can submit. This feature manages the same users on the same nodes, with every right kind, and with revoking:

- Users created on either screen appear on both. This screen refreshes when the deploy feature publishes a change, and the deploy screen refreshes its users on this feature's `permissions/users` topic.
- `user create` here takes any rights. Like deploy's `user add`, creating a user that exists grants only what it lacks.
- Act-as rights that deploy or the seed granted to `ledger-api-user` show up here as that user's rights. They cannot be revoked here, because the user is Sandtable's own.
- Both add users to the spec with the same `adopt-user` change.

## Not verified yet

- How soon a change of rights applies to requests. The node may keep a user's rights for a short time after a change; the documents do not say how long. A proof right after a change can show the old outcome; the screen says so when the node and the rights disagree. The qualification suite waits up to a minute for each change and prints how long it took.
- Whether `CanActAsAnyParty` includes reading and executing as any party (above).
- The node's exact error codes for a refused read and for an unknown user. The tests use the testkit's fake, which answers `PERMISSION_DENIED` and `UNAUTHENTICATED`. The qualification suite checks only that a code is present.

## Code

```
shared/   routes, request schemas, response types, CLI commands, the rights vocabulary (rights.ts), and the sentences that describe a change (statements.ts)
server/   the ServerModule, one file per area, and a test harness over the testkit's FakeNodeAccess (testing/harness.ts)
web/      the WebModule, the screen with one component per tab, and the screens' pure logic (view.ts)
```

## Tests

```sh
node --test features/permissions/**/*.test.ts
```

Handlers run against the testkit's `FakeNodeAccess`, which enforces rights and answers with Canton's error codes, so a refusal in the tests is one a node gives. The qualification suite in `e2e/permissions/permissions.qual.ts` runs against a real network with `npm run qualify -- permissions`, and its header says what it needs.
