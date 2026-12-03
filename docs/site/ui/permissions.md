# Permissions

The Permissions screen shows the ledger users on each validator and their rights, changes them, and asks a node what a user is allowed and refused. In the shared layout, every Ledger API request carries a token for one user, and the participant allows only what that user's rights allow.

It has three tabs: **Users and rights**, **Parties**, and **Try as user**. The screen writes the spec only when you ask it to, so a user you make is shown as not in the spec, with **Add to spec**.

## Users and rights

The tab has one card per validator, with each user's rights as chips, and a legend above the cards says what the chips mean:

| Chip | Means |
| --- | --- |
| Green, with a dot | The node has the right, and the spec declares it |
| Plain | The node has the right; the spec does not declare it |
| Dashed, with a ring | The spec declares the right, and the node does not have it |

- **Grant** opens a form that says what the user will be able to do before it runs.
- **×** on a chip revokes that right. The daemon first says what would stop working, and the screen revokes the right only after you confirm. Revoking `readAs` from a user that also has `actAs` for the same party stops nothing, and the answer says so.
- **Delete** (the bin icon) works the same way. It first says what stops working, then deletes the user with all its rights, and leaves the party in place.
- **Try** opens the user in **Try as user**.
- **Create user**, in the header, creates a user with any rights, or grants the rights it lacks to one that exists.
- **Add to spec** shows the exact changes first. **Add the rest to spec** appears on a user the spec has, when the node has rights the spec does not list.

### Sandtable's own users

`ledger-api-user` signs every admin call Sandtable makes, and `st-reader` reads as any party for the views of a whole validator. Both are marked "Sandtable". Sandtable refuses to revoke their rights or delete them, and they cannot be added to the spec, but you can grant them more.

The user named after the validator, such as `bank-a` on `bank-a`, is the validator app's wallet user. It cannot be deleted, because the wallet signs in as it, but its rights can be revoked.

## Rights

| Right | Allows |
| --- | --- |
| `actAs:alice` | Submitting commands as alice, and reading what alice can see. It includes execute-as alice |
| `readAs:alice` | Reading what alice can see |
| `executeAs:alice` | Preparing and executing submissions as alice, without reading |
| `actAsAnyParty`, `readAsAnyParty`, `executeAsAnyParty` | The same, for every party on the participant |
| `participantAdmin` | Managing users, rights, parties, and packages. Not acting or reading as a party |
| `identityProviderAdmin` | Managing the users and parties of the user's identity provider |

A party right names an alias, resolved on the validator, or a party id. Hyphens and upstream's names work too: `act-as:alice`, `CanReadAs:bob`, `participant-admin`.

The documentation does not say whether `actAsAnyParty` includes reading and executing as any party, as `actAs` does for one party. Sandtable assumes that it does, and marks such answers "assumed".

## Parties

For each party, the tab shows a table grouped by validator, with the users that can act, read, or execute as the party and the right that allows it. A validator that could not be read is shown as unknown for every party.

## Try as user

Choose a validator, a user, and what to ask: can it act, read, or execute as a party, or administer the participant? The answer is **allowed**, **denied**, or **unknown**, with the right that allows it or why none does.

Tick **Prove it with the user's own token** to have the node answer too. Sandtable makes a harmless read with the user's token and shows each step:

| Asked | Read | A pass shows |
| --- | --- | --- |
| anything | The ledger end | The node accepts the user's token |
| read-as or act-as a party | A page of that party's updates | The node lets the user read as the party |
| read-as or act-as any party | A page of every party's updates | The node lets the user read as any party |
| participant or identity provider admin | The list of users | The user has one of the two |
| execute-as | Nothing beyond the ledger end | Executing is not harmless, so it is not tried |

Acting is checked only when a command is submitted, and submitting is not harmless, so a proof of act-as shows the reading that act-as includes. A read the node refuses is **denied**, with the node's error code, and anything else that fails, such as a timeout, is **unknown**. Where the node and the rights disagree, the answer says so.

> **Note** A node may keep a user's old rights for a short time after a change, so a proof right after a grant or revoke can show the old outcome.

## The app filter

With the [app filter](opening.md#filtering-by-app) on, **Users and rights** and **Try as user** show the selected apps' validators and their users. **Parties** shows the parties the apps' specs declare or their validators host.

## From the command line

```sh
sandtable users [--unit bank-a]
sandtable user create alice-app --on bank-a --rights actAs:alice,readAs:bob
sandtable grant alice-app readAs:bob --on bank-a
sandtable revoke alice-app actAs:alice --on bank-a                  # says what stops working, revokes nothing
sandtable revoke alice-app actAs:alice --on bank-a --confirm        # revokes
sandtable user delete alice-app --on bank-a                         # says what stops working, deletes nothing
sandtable user delete alice-app --on bank-a --confirm               # deletes
sandtable can alice-app act-as alice --on bank-a --prove
sandtable party access alice
sandtable user adopt alice-app --on bank-a --preview
```
