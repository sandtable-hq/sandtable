# Connect your app

Your application reaches a Sandtable network as it would reach any Canton validator: through a validator's JSON or gRPC Ledger API, with a token for a ledger user. Sandtable gives you every value it needs, the addresses, the party ids, the users, and the tokens, as JSON, as environment variables, or filled into a config file of your own. You never copy one by hand, and party ids, which differ on every network, never end up in your code.

<!-- Everything on this page is built (phase A1). The app gateway that serves an example's UI itself is phase A2: see open.md. -->

## What Sandtable gives you

`sandtable env` prints the **connection contract**: for every unit, its kind, its endpoints, its parties by alias, the ledger users the spec seeds on it, and an admin token.

```sh
npx sandtable env --root my-net
```

```json
{
  "version": 1,
  "network": "demo",
  "audience": "https://canton.network.global",
  "units": [
    {
      "id": "bank-a",
      "kind": "validator",
      "endpoints": [
        { "name": "ledger-api", "address": "127.0.0.1:20101", "protocol": "grpc", "auth": "token" },
        { "name": "json-api", "address": "http://127.0.0.1:20175", "protocol": "http", "auth": "token" }
      ],
      "parties": { "alice": "alice::1220fa1d…" },
      "users": ["alice-app"],
      "adminToken": "eyJhbGciOiJIUzI1NiIs…"
    }
  ]
}
```

| Field | Holds |
| --- | --- |
| `version` | The contract's version, `1`. It changes only when a field changes meaning or goes away. A field added within a version is ignored by clients that do not know it |
| `network` | The network's name |
| `audience` | The `aud` claim every Ledger API token of this network carries |
| `units[].endpoints` | Each endpoint's name, address, protocol, and whether it needs a token. `json-api` is the JSON Ledger API, `ledger-api` the gRPC one. Every address is on 127.0.0.1 |
| `units[].parties` | Each party the spec's [seed](../concepts/seed.md) hosts on the unit, by alias, with the id it got on this network |
| `units[].users` | The ledger users the seed creates on the unit |
| `units[].adminToken` | A token for `ledger-api-user`, the participant's admin user |

The same contract is:

- **in a file.** The daemon keeps `.sandtable/<network>/env.json` in your project, readable by you only, and rewrites it whenever the contract changes: when it starts on a network that exists, after every plan, and within seconds of an edit to the users in the spec. A tool can read it without asking the daemon.
- **on the API.** `GET /api/env` answers it, and the event stream sends it on the `env` topic each time it changes. See [Routes and events](../api/routes.md).
- **on the Connect screen**, described [below](#the-connect-screen).

Units the spec names but that are not created yet are left out. Ports stay with a unit as long as it exists: the lock records its port block.

> **Danger** Tokens are HS256 JWTs signed with upstream's public demo secret, `unsafe`. They tell users apart and keep nobody out. Never point this network at anything of real value, and keep files with tokens out of git.

## Environment variables

`--format dotenv` writes the contract as variables, one per value. `--out` writes them to a file, readable by you only, instead of printing them:

```sh
npx sandtable env --format dotenv --out .env --root my-net
```

```text
# Sandtable network demo, connection contract version 1. Every address is on 127.0.0.1.
# The tokens are signed with upstream's public demo secret: they tell users apart and keep nobody out.
# Keep this file out of git.
SANDTABLE_NETWORK=demo
SANDTABLE_AUDIENCE=https://canton.network.global

# bank-a (validator)
SANDTABLE_BANK_A_LEDGER_API=127.0.0.1:20101
SANDTABLE_BANK_A_JSON_API=http://127.0.0.1:20175
SANDTABLE_BANK_A_PARTY_ALICE=alice::1220fa1d…
SANDTABLE_BANK_A_ADMIN_TOKEN=eyJhbGciOiJIUzI1NiIs…
```

| Variable | Holds |
| --- | --- |
| `SANDTABLE_NETWORK` | The network's name |
| `SANDTABLE_AUDIENCE` | The token audience |
| `SANDTABLE_<UNIT>_<ENDPOINT>` | An endpoint's address, such as `SANDTABLE_BANK_A_JSON_API` |
| `SANDTABLE_<UNIT>_PARTY_<ALIAS>` | A party's id, such as `SANDTABLE_BANK_A_PARTY_ALICE` |
| `SANDTABLE_<UNIT>_ADMIN_TOKEN` | The unit's admin token |

Ids are uppercased, and every character that is not a letter or a digit becomes `_`. If two values would get the same name, such as the aliases `alice-1` and `alice_1` on one unit, `env` stops and names both, so one never silently replaces the other. Rename one in `sandtable.json`.

`--format shell` writes the same as `export` lines, quoted for a POSIX shell:

```sh
eval "$(npx sandtable env --format shell --root my-net)"
echo "$SANDTABLE_BANK_A_JSON_API"
```

## Templates

When your application reads its own config file, write that file as a template and let Sandtable fill it in. A placeholder is one of:

| Placeholder | Becomes |
| --- | --- |
| `{{ network }}` | The network's name |
| `{{ audience }}` | The token audience |
| `{{ units.<unit>.endpoints.<name> }}` | An endpoint's address, such as `{{ units.bank-a.endpoints.json-api }}` |
| `{{ units.<unit>.parties.<alias> }}` | A party's id, such as `{{ units.bank-a.parties.alice }}` |
| `{{ token <unit> <user> }}` | A token for a ledger user on a unit, such as `{{ token bank-a alice-app }}` |

For example, a `config.yaml.tmpl`:

```text
ledger:
  url: {{ units.bank-a.endpoints.json-api }}
  token: {{ token bank-a alice-app }}
party: {{ units.bank-a.parties.alice }}
```

```sh
npx sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
```

- Each placeholder is replaced by its value as it is, without quotes. Spaces inside the braces are optional.
- There is no logic and no loop.
- `\{{` writes a literal `{{`. A placeholder opens and closes on one line.
- The whole template is checked before anything is minted. A placeholder Sandtable does not know, or one that names a unit, endpoint, or alias the network does not have, is an error that gives its line, and every such problem is listed at once:

  ```text
  config.yaml.tmpl cannot be filled in:
    line 2: {{ units.bank-z.endpoints.json-api }}: network demo has no unit bank-z. Its units: global, bank-a, bank-b
    line 4: unknown placeholder {{ tokn bank-a alice-app }}. A placeholder is {{ network }}, …
  ```

Run it again after the network changes, such as after you add a validator or create the network anew: party ids differ on every new network.

## Tokens for a user

A token acts as one ledger user, with that user's rights:

```sh
npx sandtable token alice-app --on bank-a --root my-net
```

It prints only the token, so a script can take it: `TOKEN=$(npx sandtable token alice-app --on bank-a)`. `--json` prints the audience too.

- The users the spec's seed creates have the rights the seed gives them. `ledger-api-user` is the participant's admin: it can manage users and parties and upload DARs, but it cannot act or read as a party without a right for it.
- A token can be minted for any user id. The node refuses it when the user does not exist there.
- Tokens have no expiry.
- The CLI asks the daemon, `POST /api/tokens` with `{ "unit": "bank-a", "user": "alice-app" }`. An agent needs operate access for it, because a token carries the user's rights. See [Agent access and tokens](../agents/access.md).

## The Connect screen

**Connect**, right after **Network** in the sidebar, shows a card for each validator, and one for the super validator last:

- **Endpoints**, each with a copy button. Those with no auth, such as the Admin API, are marked.
- **Parties** by alias, with their ids.
- **Users** the spec seeds on the unit.
- **Token**: pick one of those users, the participant admin, or **Another user…** to type an id, and choose **Mint token**. The token appears with a copy button.
- **Try it**: snippets for the chosen user, as curl against the JSON Ledger API, TypeScript `fetch`, or the gRPC settings: host, port, audience, and how tokens are signed. After you mint a token, the snippets carry it; before, they show the command that mints one.

**Download .env** and **Download env.json** in the header save the variables and the contract for the whole network, the same as `env --format dotenv` and `env`. Both hold admin tokens. A browser saves the first as `<network>.env`: rename it to `.env`.

The snippets call two JSON Ledger API paths: `GET /v2/state/ledger-end`, which any user may call, and `GET /v2/users/<user>/rights`, which a user may call for itself.

## A backend

A backend runs on your machine, so it can hold a token. Give it its values through a template:

```text
LEDGER_URL={{ units.bank-a.endpoints.json-api }}
LEDGER_TOKEN={{ token bank-a alice-app }}
ALICE={{ units.bank-a.parties.alice }}
```

```sh
npx sandtable env --template backend.env.tmpl --out .env --root my-net
node --env-file=.env server.ts
```

```ts
const ledger = process.env.LEDGER_URL;
const token = process.env.LEDGER_TOKEN;

async function ledgerGet<T>(path: string): Promise<T> {
  const response = await fetch(`${ledger}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`GET ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

const { offset } = await ledgerGet<{ offset: number }>("/v2/state/ledger-end");
console.log(`bank-a's ledger is at offset ${offset}; acting as ${process.env.ALICE}`);
```

The same works with `.env` from `--format dotenv`, using the `SANDTABLE_*` names, plus a token from `sandtable token`.

## A browser UI through a dev-server proxy

A page in a browser should not hold a ledger token. While you develop a UI, let its dev server add the token as it forwards the UI's ledger calls. The page then calls relative paths, needs no CORS, and never sees a token.

With Vite, write the values to `.env.local`, which Vite reads and Vite's own `.gitignore` leaves out. Vite shows a page only the variables that start with `VITE_`, so the token stays in the dev server:

```text
LEDGER_URL={{ units.bank-a.endpoints.json-api }}
LEDGER_TOKEN={{ token bank-a alice-app }}
VITE_ALICE_PARTY={{ units.bank-a.parties.alice }}
```

```sh
npx sandtable env --template ui.env.tmpl --out .env.local --root my-net
```

```ts
// vite.config.ts
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    server: {
      proxy: {
        // The page calls /v2/...; the dev server adds alice-app's token and forwards it to bank-a.
        "/v2": { target: env.LEDGER_URL, changeOrigin: true, headers: { Authorization: `Bearer ${env.LEDGER_TOKEN}` } },
      },
    },
  };
});
```

```ts
// In the page
const { offset } = await (await fetch("/v2/state/ledger-end")).json();
const alice = import.meta.env.VITE_ALICE_PARTY;
```

To act as a second user, add a second prefix with its own token and strip the prefix with `rewrite`.

> **Note** Whether the JSON Ledger API answers every call a UI makes through such a proxy, streams included, has not been checked on a live network yet: that is experiment E15 of phase A0. If your UI is part of an example, Sandtable can serve it itself, on its own origin, and add tokens only for the users the app declares in the spec, so you do not need this proxy: see [Open an example](open.md).

## Agents

An agent connected over [MCP](../agents/mcp.md) gets the same values: `network_env` answers the contract as JSON, or with `format` as the dotenv file or shell lines. `mint_token` mints a token for a user on a unit, and is offered only to agents with operate access.
