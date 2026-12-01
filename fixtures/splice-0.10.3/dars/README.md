# DARs

Two DARs copied without change from the stack's images, for the tests of `packages/dar` and of the deploy feature's forms. They are the smallest that between them have templates, choices with record arguments, contract ids, interfaces, variants, maps, and decimals.

| File | sha256 | What it has |
| --- | --- | --- |
| `splice-validator-lifecycle-0.1.0.dar` | `499eb023b171ad3dddaa92e1595698326457ce856afd6a48f6c2abb2d3a0383a` | Two templates (`ValidatorOnboarding`, `UsedSecret`), consuming choices with record arguments, a result with a contract id |
| `splice-api-token-transfer-instruction-v1-1.0.0.dar` | `e4c73aa7ae73fb2fc330b938ffb99f568792321640ba4b9472902aa8d742c994` | Two interfaces with nonconsuming choices, variants whose constructors take records, `Map Party Text`, `Decimal`, `Optional (ContractId _)`, and dependencies with their own interfaces |

AGENTS.md forbids modified copies of upstream files, not unmodified ones. To check them: `shasum -a 256 *.dar`. They are licensed by the Splice project (Apache-2.0), as the `.daml` sources inside them say.
