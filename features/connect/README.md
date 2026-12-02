# features/connect

The Connect screen: what an application needs to reach the network, per validator, and nothing to copy by hand. Phase A1 of milestone A (PLAN.md section 18).

## What it offers

- **The Connect screen** (`/connect`, after Permissions in the sidebar). A list of the validators, grouped by app, beside the one in view, which the address holds (`/connect/units/<id>`, `/connect/apps/<id>`; one select below 900px). For the validator in view:
  - its Ledger API endpoints first, each with a copy button, the others folded, with a warning on those with no auth;
  - its parties by alias with their ids;
  - under each value, its `SANDTABLE_*` variable and its template placeholder;
  - the ledger users the spec seeds on it;
  - a token picker: one of those users, the participant admin `ledger-api-user`, or a typed user id. **Mint token** shows a token with a copy button;
  - snippets for that user, switched with a segmented control: curl against the JSON Ledger API, TypeScript `fetch`, and the gRPC settings (host, port, audience, and how tokens are signed). With a minted token they carry it; without one they say how to get one.
- **Downloads** for the whole network in the header: `<network>.env`, the `SANDTABLE_*` variables, and `env.json`, the connection contract. Both hold admin tokens.

The snippets call only JSON Ledger API paths `packages/canton-client` calls too: `GET /v2/state/ledger-end`, which any user may ask, and `GET /v2/users/<id>/rights`, which a user may ask for itself (Canton's authorization docs).

## How it works

- It has no routes of its own, so it has only `web/`. It reads the core's `GET /api/env` under the model's `CORE_QUERY_KEYS.env`, which the shell keeps current from the `env` topic, and mints with the core's `POST /api/tokens`.
- The env is checked with the model's `EnvSchema`; a daemon that serves another version of the contract is reported, not guessed at. A failed read shows the last env read with the error, or unknown before the first.
- The dotenv file comes from the model's `formatDotenv`, the same as `sandtable env --format dotenv`. Two values that would share a variable name are reported, and the `.env` download is turned off.
- `web/view.ts` holds everything the screen says and every snippet, without React, and `web/view.test.ts` tests it.
