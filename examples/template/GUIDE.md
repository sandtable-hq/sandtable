# My example

<!-- The walkthrough of your example, shown in Sandtable's guide panel beside its screens. Every ##
heading is a step: say what to do in your app, then link to what to look at in Sandtable.

Links that start with sandtable: open a Sandtable screen, such as sandtable:/connect, and
sandtable:app/<app id> opens your app. In a link's query, since=step becomes "after the offset the
validator had reached when the person opened this step", so a link to
sandtable:/ledger/units/<validator>/updates/latest?since=step shows the transaction the step made.
Parties go by their alias from seed.parties, and templates as Module:Template. `sandtable check`
warns about a link that leads nowhere. -->

alice, on bank-a, sends bob, on bank-b, a note. bob reads it and acknowledges it.

| Party | Hosted on | Ledger user the app acts as |
| --- | --- | --- |
| alice | bank-a | `alice-app` |
| bob | bank-b | `bob-app` |

## Before you start

Open the example and approve what it brings:

```sh
sandtable open .
```

It prints the address of Sandtable and of the app. Keep this guide open in Sandtable, and open [the app](sandtable:app/my-example) next to it. **You are**, at the top right of the app, picks the user the app acts as.

## 1. alice sends bob a note

In [the app](sandtable:app/my-example), pick **alice**, write a note to bob, and choose **Send**.

Then look at:

- **[The transaction](sandtable:/ledger/units/bank-a/updates/latest?since=step)**: one created `Note`, signed by alice and observed by bob.
- **[The same transaction on bank-b](sandtable:/ledger/units/bank-b/updates/latest?since=step)**: bob is a stakeholder of the note, so bank-b has it too, with the same update id. Its privacy view shows both validators see it.
- **[bob's notes](sandtable:/ledger/units/bank-b/parties/bob/contracts?template=Main:Note)**, with their fields.

## 2. bob acknowledges it

In [the app](sandtable:app/my-example), pick **bob**. The note is under **What bob sees**. Choose **Acknowledge**.

Then look at:

- **[The transaction](sandtable:/ledger/units/bank-b/updates/latest?since=step)**: the `Acknowledge` exercise, which archives the note. Its workflow leads back to the note alice sent.
- **[alice's notes](sandtable:/ledger/units/bank-a/parties/alice/contracts?template=Main:Note)**: none left.

## What you saw

- A contract reaches the validators of its stakeholders: alice's and bob's.
- The app acted as two users on two validators without holding a token.
