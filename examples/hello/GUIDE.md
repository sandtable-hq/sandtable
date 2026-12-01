# Hello, Canton

An issuer gives alice a token. alice offers it to bob, and bob accepts. Three transactions, three parties, two validators:

| Party | Hosted on | Ledger user the app acts as |
| --- | --- | --- |
| issuer | bank-a | `issuer-app` |
| alice | bank-a | `alice-app` |
| bob | bank-b | `bob-app` |

Each step says what to do in [the app](sandtable:app/hello), then links to what to look at in Sandtable. Open a step before you act: Sandtable notes where each validator's ledger is, so the step's links show exactly what your action did. By the end you will have seen that a validator holds only what its parties are entitled to see, and that one transaction looks different from each validator.

## Before you start

Open the example, approve what it brings, and wait until the network is up:

```sh
sandtable open examples/hello
```

It prints two addresses: Sandtable's, and the app's. Keep this guide open in Sandtable, and open [the app](sandtable:app/hello) next to it. If the app says it is not approved, approve the example on the [Apps](sandtable:/apps) screen.

The app's **You are** switcher, at the top right, picks the ledger user the app acts as: the issuer, alice, or bob. The app never holds a token: Sandtable's app gateway adds one for the user you pick, and only for the users this example declares. Every call it makes shows on the [Apps](sandtable:/apps) screen, under **Calls**.

## 1. See what the app is connected to

Open [Connect](sandtable:/connect).

- The **bank-a** card lists the parties `issuer` and `alice` with their ids, and the users `issuer-app` and `alice-app`. The **bank-b** card lists `bob` and `bob-app`.
- The ids end in a long fingerprint that differs on every network. The app shows the same ids in its **Parties** table: it read them from Sandtable by alias, so nothing in its code names a party id.

## 2. The issuer gives alice a token

In [the app](sandtable:app/hello), pick **issuer** under **You are**, keep or change the description, and choose **Issue the token**.

Then look at:

- **[The transaction](sandtable:/ledger/units/bank-a/updates/latest?since=step)** on bank-a. Its tree has one event: a created `Token`, signed by issuer and observed by alice. Its offset is the one the app shows under **Last transaction**.
- **Who saw it.** From the transaction, open its privacy view: bank-a **sees** it, while bank-b and the SV's participant show **no events**. [bank-b's updates](sandtable:/ledger/units/bank-b?since=step) since this step are empty: no party on bank-b is a stakeholder of the token, so bank-b never received it.
- **The contract it created.** [alice's tokens](sandtable:/ledger/units/bank-a/parties/alice/contracts?template=Hello:Token), with their fields. Open the token to see its lifecycle: created by this transaction, signed by issuer, observed by alice, seen only on bank-a.
- **[bob's tokens](sandtable:/ledger/units/bank-b/parties/bob/contracts?template=Hello:Token)**: none. In the app, switch to **bob**: he sees no tokens or offers either.

## 3. alice offers the token to bob

In [the app](sandtable:app/hello), pick **alice** and choose **Offer to bob**.

Then look at:

- **[The transaction on bank-a](sandtable:/ledger/units/bank-a/updates/latest?since=step).** Its tree has two events. `Offer`, exercised on alice's token, is consuming: it archives the token. Under it is the created `TransferOffer`, signed by issuer and alice and observed by bob. Open its workflow: the token this transaction used was created in step 2.
- **[The same transaction on bank-b](sandtable:/ledger/units/bank-b/updates/latest?since=step).** It has the same update id at a different offset: update ids are the same on every participant, offsets are not. Its tree has only the created `TransferOffer`. bob is a stakeholder of the offer, not of the token, so bank-b never sees the `Offer` exercise or the token it archived.
- **Who saw it.** Its privacy view shows that both validators **see** this transaction, each with its own events.
- **The contracts it changed.** [Tokens on bank-a](sandtable:/ledger/units/bank-a/contracts?template=Hello:Token): alice's is gone. [Transfer offers on bank-b](sandtable:/ledger/units/bank-b/parties/bob/contracts?template=Hello:TransferOffer): bob's offer, with the token's description and issuer copied into it.

In the app, switch to **bob**: he sees the offer, and the next step is his.

## 4. bob accepts

In [the app](sandtable:app/hello), pick **bob** and choose **Accept**.

Then look at:

- **[The transaction on bank-b](sandtable:/ledger/units/bank-b/updates/latest?since=step).** `Accept`, exercised on the offer, archives it. Its child is a created `Token` owned by bob and signed by the issuer. bob could create a token signed by the issuer because the offer carried the issuer's signature: no second step by the issuer was needed.
- **[The same transaction on bank-a](sandtable:/ledger/units/bank-a/updates/latest?since=step).** issuer and alice signed the offer that `Accept` consumed, so they witness the exercise and everything under it, bob's new token included. Its workflow now runs from the token in step 2, through the offer in step 3, to bob's token.
- **The contracts it changed.** [bob's tokens](sandtable:/ledger/units/bank-b/parties/bob/contracts?template=Hello:Token): his new token. [Tokens on bank-a](sandtable:/ledger/units/bank-a/contracts?template=Hello:Token): bob's token is there too, because the issuer, hosted on bank-a, signs it. [alice's tokens](sandtable:/ledger/units/bank-a/parties/alice/contracts?template=Hello:Token): none. She saw the token being created, but she is not one of its stakeholders, so it is not one of her contracts.

## What you saw

- A contract reaches only its stakeholders' validators: signatories and observers.
- A party that takes part in an exercise also sees what the exercise creates, without becoming a stakeholder of it.
- The same transaction has one update id everywhere, and each validator holds only its own parties' part of it.
- Party ids differ on every network, and an app reads them by alias. The app reached two validators as three users without ever holding a token or an address.

## Try more

- Issue a few tokens and offer them one by one: with more than one token, the app asks which. Watch [updates as they happen](sandtable:/ledger/live?template=Hello:Token) while you do.
- As **bob**, choose **Decline** on an offer, or as **alice**, **Withdraw** it. Either way alice gets her token back, in a new contract with a new id: see [alice's tokens](sandtable:/ledger/units/bank-a/parties/alice/contracts?template=Hello:Token).
- Try something the model forbids, such as accepting an offer twice. The app's call fails, and the [Apps](sandtable:/apps) screen shows the node's reason under **Calls**.
- The Daml model is in `daml/src/Hello.daml`, and `daml/test/HelloTest.daml` shows, in Daml Script, what each party may not do: alice cannot issue a token, bob cannot offer alice's, alice cannot accept her own offer.
