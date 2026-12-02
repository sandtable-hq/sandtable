# Hello, Canton

Sandtable's hello example: an issuer gives alice a token on bank-a, alice offers it to bob on bank-b, and bob accepts. Its UI acts as each of the three parties in turn, and its guide, [GUIDE.md](GUIDE.md), shown beside Sandtable's screens, links each step to what to look at: the transaction it made on each validator, its tree, who saw it, and the contracts it changed.

It is built from the example template in `../template`, and is the example that phase A2 of Sandtable's plan is qualified with (`e2e/examples/hello.qual.ts`).

## Open it

From the root of the Sandtable repository:

```sh
sandtable open examples/hello
```

Sandtable shows what the example brings, asks you to approve it, brings up an SV and two validators, seeds them, and prints the address of Sandtable and of the app.

## What is in it

| Path | Holds |
| --- | --- |
| `sandtable.json` | The network: an SV, `bank-a`, and `bank-b`. The seed allocates `issuer` and `alice` on bank-a and `bob` on bank-b, creates a ledger user for each with the right to act as it, and uploads the DAR to both validators. The app `hello` serves `ui/`, reaches both validators, and acts as the three users |
| `daml/src/Hello.daml` | The model: `Token` and `TransferOffer` |
| `daml/test/` | Daml Script tests of the workflow and of what each party may not do |
| `daml/sandtable-hello-0.1.0.dar` | The built model, which the seed uploads |
| `ui/` | The app: `index.html`, `app.js`, `style.css`, and `sandtable.js`, the client module, copied unchanged from the template. The optional Wallet card is `wallet-panel.js`, with `wallet.js`, the template's wallet client: it issues a token through Sandtable's CIP-103 wallet, as a dApp would |
| `GUIDE.md` | The walkthrough |

## The model

- `Token`: signed by its issuer, observed by its owner. The issuer gives one without asking the owner, since holding a token obliges nothing.
- `Offer`, a choice of the owner on a token: archives the token and creates a `TransferOffer`, signed by the issuer and the owner, and observed by the new owner.
- `Accept`, a choice of the new owner: archives the offer and creates the new owner's token. The offer carries the issuer's signature, so the issuer need not act again.
- `Decline` (the new owner) and `Withdraw` (the owner) archive the offer and give the owner the token back.

## The DAR

The DAR is committed, so the example opens without Daml tools.

| | |
| --- | --- |
| File | `daml/sandtable-hello-0.1.0.dar` |
| Package | `sandtable-hello` 0.1.0, main package id `07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5` |
| Built with | dpm, Daml SDK 3.4.11, Daml-LF 2.2 |
| Size | 372,757 bytes |
| sha256 | `e6836ad5955c99ba549147f472be5a887e870f6a79ca6573c6b7ec1418b70fde` |

Sandtable's lock records each seeded DAR's checksum and main package. The build is reproducible: building again with the same SDK gives the same bytes.

> **Note** The SDK version is the one installed where the DAR was built, not the stack's. Whether the stack's Canton accepts a DAR built with it is checked live, by the qualification suite.

To build it again, with `dpm` and the SDK that `daml/daml.yaml` names installed:

```sh
cd daml
dpm build -o sandtable-hello-0.1.0.dar
cd test && dpm test
```

Then update the sha256 above: `shasum -a 256 daml/sandtable-hello-0.1.0.dar`. A change to the model changes the package id, so give it a new version in `daml.yaml`, and the DAR a new name in `sandtable.json`.

## Checks

The Sandtable repository's tests (`examples/test/`) check, without Docker, that the spec is valid, that the files it names exist, that the app's users are seeded on its validators, that `ui/sandtable.js` and `ui/wallet.js` are the template's, and that the sha256 above is the DAR's.
