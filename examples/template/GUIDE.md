# My example

<!-- The walkthrough of your example. Sandtable shows it next to its own screens. Write one section
per step: what to do in your app, then what to look at in Sandtable and what it shows. -->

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

It prints the address of Sandtable and of the app. Open both. **You are**, at the top right of the app, picks the user the app acts as.

## 1. alice sends bob a note

In the app, pick **alice**, write a note to bob, and choose **Send**.

In Sandtable, open **Ledger**, then **Updates**, and pick **bank-a**. Open the newest transaction: one created `Note`, signed by alice and observed by bob. Pick **bank-b**: the same update id is there, because bob is a stakeholder of the note.

## 2. bob acknowledges it

In the app, pick **bob**. The note is under **What bob sees**. Choose **Acknowledge**.

In Sandtable, on **bank-b**, the newest transaction is the `Acknowledge` exercise, which archives the note. Its **Privacy view** shows that both validators see it.

## What you saw

- A contract reaches the validators of its stakeholders: alice's and bob's.
- The app acted as two users on two validators without holding a token.
