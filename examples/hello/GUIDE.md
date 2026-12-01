# Hello, Canton

An issuer gives alice a token. alice offers it to bob, and bob accepts. Three transactions, three parties, two validators:

| Party | Hosted on | Ledger user the app acts as |
| --- | --- | --- |
| issuer | bank-a | `issuer-app` |
| alice | bank-a | `alice-app` |
| bob | bank-b | `bob-app` |

Each step below says what to do in the example's app, then what to look at in Sandtable. Keep both open side by side. By the end you will have seen that a validator holds only what the parties it hosts are entitled to see, and that one transaction looks different from each validator.

## Before you start

Open the example, approve what it brings, and wait until the network is up:

```sh
sandtable open examples/hello
```

It prints two addresses: Sandtable's, and the app's. Open both.

The app's **You are** switcher at the top right picks the ledger user the app acts as: the issuer, alice, or bob. The app never holds a token: Sandtable's app gateway adds one for the user you pick, and only for the users this example declares.

## 1. See what the app is connected to

In Sandtable, open **Connect**.

- The **bank-a** card lists the parties `issuer` and `alice` with their ids, and the users `issuer-app` and `alice-app`. The **bank-b** card lists `bob` and `bob-app`.
- The ids end in a long fingerprint that differs on every network. The app shows the same ids in its **Parties** table: it read them from Sandtable by alias, so nothing in its code names a party id.

## 2. The issuer gives alice a token

In the app, pick **issuer** under **You are**, keep or change the description, and choose **Issue the token**.

In Sandtable, open **Ledger**, then **Updates**, and pick **bank-a**:

- The newest update is a transaction of the `Hello:Token` template, witnessed by issuer and alice. Its offset is the one the app shows under **Last transaction**.
- Open it. The tree has one event: a created `Token`, signed by issuer, observed by alice.
- Pick **bank-b**. Its list has no such update: no party on bank-b is a stakeholder of the token, so bank-b never received it.
- Back on bank-a's transaction, choose **Privacy view**. bank-a **sees** it. bank-b and the SV's participant show **no events**.

In the app, switch to **bob**: he sees no tokens or offers.

## 3. alice offers the token to bob

In the app, pick **alice** and choose **Offer to bob**.

In Sandtable, on **bank-a**, open the newest transaction:

- The tree has two events. `Offer`, exercised on alice's token, is consuming: it archives the token. Under it, as its child, is the created `TransferOffer`, signed by issuer and alice and observed by bob.
- Pick **bank-b** and open its newest update. It has the same update id, at a different offset: update ids are the same on every participant, offsets are not. Its tree has only the created `TransferOffer`. bob is a stakeholder of the offer, not of the token, so bank-b never sees the `Offer` exercise or the token it archived.
- Choose **Privacy view**: both validators **see** this transaction, each with its own events.

In the app, switch to **bob**: he sees the transfer offer, with the token's description and issuer copied into it, and step 3 is ready for him.

## 4. bob accepts

In the app, pick **bob** and choose **Accept**.

In Sandtable, on **bank-b**, open the newest transaction:

- `Accept`, exercised on the offer, archives it. Its child is a created `Token` owned by bob and signed by the issuer. bob could create a token signed by the issuer because the offer carried the issuer's signature: no second step by the issuer was needed.
- Pick **bank-a**. The same transaction is there too: issuer and alice signed the offer that `Accept` consumed, so they witness the exercise and everything under it, bob's new token included.
- Open **Active contracts** for **bank-a**: bob's token is there, because the issuer, hosted on bank-a, signs it. In the app, switch to **alice**: her list does not have it. She saw the token being created, but she is not one of its stakeholders, so it is not one of her contracts. The same is true from the command line: `sandtable acs bank-a --party alice`.

## What you saw

- A contract reaches only its stakeholders' validators: signatories and observers.
- A party that takes part in an exercise also sees what the exercise creates, without becoming a stakeholder of it.
- The same transaction has one update id everywhere, and each validator holds only its own parties' part of it.
- Party ids differ on every network, and an app reads them by alias. The app reached two validators as three users without ever holding a token or an address.

## Try more

- Issue a few tokens and offer them one by one: with more than one token, the app asks which.
- As **bob**, choose **Decline** on an offer, or as **alice**, **Withdraw** it. Either way alice gets her token back, in a new contract with a new id.
- The Daml model is in `daml/src/Hello.daml`, and `daml/test/HelloTest.daml` shows, in Daml Script, what each party may not do: alice cannot issue a token, bob cannot offer alice's, alice cannot accept her own offer.
