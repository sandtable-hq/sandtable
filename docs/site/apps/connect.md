# Connect your app

Your application reaches a Sandtable network the way it would reach any Canton validator, through the validator's JSON or gRPC Ledger API with a token for a ledger user. Sandtable gives you every value the application needs: the addresses, the party ids, the users, and the tokens. You get them as JSON, as environment variables, or filled into a config file of your own, so you never copy one by hand. That also keeps party ids, which differ on every network, out of your code. You run your app's UI, backend, and scripts your own way, because Sandtable serves none of them.

## What Sandtable gives you

`sandtable env` prints the **connection contract**. For every unit, the contract gives its kind, its endpoints, its parties by alias, the ledger users the spec seeds on it, and an admin token. For every [app](../concepts/spec.md#a-network-composed-of-apps), it gives the validators that run the app, its parties by alias, and its users.

```sh
sandtable env --root my-net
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
    },
    {
      "id": "issuer",
      "kind": "validator",
      "endpoints": [{ "name": "json-api", "address": "http://127.0.0.1:20375", "protocol": "http", "auth": "token" }],
      "parties": { "registry-admin": "registry-admin::1220c4e2…" },
      "users": ["registry-app"],
      "adminToken": "eyJhbGciOiJIUzI1NiIs…"
    }
  ],
  "apps": [
    {
      "id": "registry",
      "title": "Token registry",
      "validators": ["issuer"],
      "parties": { "registry-admin": "registry-admin::1220c4e2…" },
      "users": ["registry-app"]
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
| `apps[]` | Each app the network spec lists, in its order, by the `app` id and `title` of its app spec. Empty for a network of no app |
| `apps[].validators` | The validators that run the app. Their endpoints are under `units` |
| `apps[].parties` | Each party the app spec declares, by alias, with the id it got on this network |
| `apps[].users` | The ledger users the app spec declares |

The same contract is:

- **in a file.** The daemon keeps `.sandtable/<network>/env.json` in your project, readable by you only. It rewrites the file whenever the contract changes: when the daemon starts on a network that exists, after every plan, and within seconds of an edit to the users in the spec. A tool can read the file without asking the daemon.
- **on the API.** `GET /api/env` returns it, and the event stream sends it on the `env` topic each time it changes. See [Routes and events](../api/routes.md).
- **on the Connect screen**, described [below](#the-connect-screen).

Units the spec names but that are not created yet are left out of `units` and of each app's `validators`, and so are parties that are not allocated yet. A unit keeps its ports as long as it exists, because the lock records its port block.

> **Danger** Tokens are HS256 JWTs signed with upstream's public demo secret, `unsafe`, so they tell users apart but keep nobody out. Never point this network at anything of real value, and keep files with tokens out of git.

## Environment variables

`--app registry` keeps one app's part of the contract, which is the validators that run it, with their endpoints, parties, users, and tokens, and the app's entry in `apps`. To keep several apps, separate them with commas. The option works the same way for every format below and for templates, so a backend's config holds only its own app's values.

`--format dotenv` writes the contract as variables, one per value. `--out` writes them to a file, readable by you only, instead of printing them:

```sh
sandtable env --format dotenv --out .env --root my-net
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

# issuer (validator, app registry)
SANDTABLE_ISSUER_JSON_API=http://127.0.0.1:20375
SANDTABLE_ISSUER_PARTY_REGISTRY_ADMIN=registry-admin::1220c4e2…
SANDTABLE_ISSUER_ADMIN_TOKEN=eyJhbGciOiJIUzI1NiIs…

# app registry (Token registry)
SANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN=registry-admin::1220c4e2…
```

| Variable | Holds |
| --- | --- |
| `SANDTABLE_NETWORK` | The network's name |
| `SANDTABLE_AUDIENCE` | The token audience |
| `SANDTABLE_<UNIT>_<ENDPOINT>` | An endpoint's address, such as `SANDTABLE_BANK_A_JSON_API` |
| `SANDTABLE_<UNIT>_PARTY_<ALIAS>` | A party's id, such as `SANDTABLE_BANK_A_PARTY_ALICE` |
| `SANDTABLE_<UNIT>_ADMIN_TOKEN` | The unit's admin token |
| `SANDTABLE_APP_<APP>_PARTY_<ALIAS>` | A party's id under the app whose spec declares it, such as `SANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN`. The same id is also under the unit that hosts it |

Ids are uppercased, and every character that is not a letter or a digit becomes `_`. If two values would get the same name, such as the aliases `alice-1` and `alice_1` on one unit, `env` stops and names both, so one never silently replaces the other. Rename one in `sandtable.json`.

`--format shell` writes the same as `export` lines, quoted for a POSIX shell:

```sh
eval "$(sandtable env --format shell --root my-net)"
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
| `{{ apps.<app>.parties.<alias> }}` | A party's id by the app whose spec declares it, such as `{{ apps.registry.parties.registry-admin }}` |
| `{{ token <unit> <user> }}` | A token for a ledger user on a unit, such as `{{ token bank-a alice-app }}` |

For example, a `config.yaml.tmpl`:

```text
ledger:
  url: {{ units.bank-a.endpoints.json-api }}
  token: {{ token bank-a alice-app }}
party: {{ units.bank-a.parties.alice }}
```

```sh
sandtable env --template config.yaml.tmpl --out config.yaml --root my-net
```

- Each placeholder is replaced by its value as it is, without quotes. Spaces inside the braces are optional.
- A template has no logic and no loops.
- `\{{` writes a literal `{{`. A placeholder opens and closes on the same line.
- Sandtable checks the whole template before it mints anything. A placeholder it does not know is an error, and so is one that names a unit, app, endpoint, or alias the network does not have. Each error gives its line, and Sandtable lists every such problem at once:

  ```text
  config.yaml.tmpl cannot be filled in:
    line 2: {{ units.bank-z.endpoints.json-api }}: network demo has no unit bank-z. Its units: global, bank-a, bank-b
    line 4: unknown placeholder {{ tokn bank-a alice-app }}. A placeholder is {{ network }}, …
  ```

Run the command again after the network changes, such as after you add a validator or create the network anew, because party ids differ on every new network.

## Tokens for a user

A token acts as one ledger user, with that user's rights:

```sh
sandtable token alice-app --on bank-a --root my-net
```

The command prints only the token, so a script can capture it with `TOKEN=$(sandtable token alice-app --on bank-a)`. With `--json`, it prints the audience too.

- The users the spec's seed creates have the rights the seed gives them. `ledger-api-user` is the participant's admin. It can manage users and parties and upload DARs, but it needs a right for a party before it can act or read as that party.
- You can mint a token for any user id, but the node refuses the token when that user does not exist on it.
- Tokens have no expiry.
- The CLI gets the token from the daemon with `POST /api/tokens` and the body `{ "unit": "bank-a", "user": "alice-app" }`. An agent needs operate access to call it, because a token carries the user's rights. See [Agent access and tokens](../agents/access.md).

## The Connect screen

**Connect** is for wiring an app to the network. You pick the validator the app talks to, and the screen puts everything the app needs from that validator in one place.

The validators are listed on the left. When the network is composed of apps, the list groups them by app, in the order the network spec lists the apps. The validators of no app come next, such as a wallet validator for the people who use the apps, and the super validator comes last. Each app also has an entry of its own. Below 900 pixels wide, the list becomes one **Show** menu above the rest. With the [app filter](../ui/opening.md#filtering-by-app) on, the list shows only the selected apps.

The right side shows the validator you picked:

- **Ledger API**: the JSON and gRPC Ledger API addresses, each with a copy button.
- **Parties** by alias, with their ids and a copy button.
- **Users** the spec seeds on the validator.
- **Other endpoints**, folded, which holds the Admin API and the rest. Endpoints with no auth are marked.
- Under every address and party id, the names your project uses for it. One is the variable that `sandtable env --format dotenv` writes it as, such as `SANDTABLE_WALLET_A_JSON_API`, and the other is the placeholder a template uses for it, such as `{{ units.wallet-a.endpoints.json-api }}`.
- **Use it**: pick one of the validator's users, the participant admin, or **Another user…** to type an id, and choose **Mint token**. The token appears with a copy button. **Try it** has snippets for that user as curl against the JSON Ledger API, as TypeScript `fetch`, or as the gRPC settings. The gRPC settings are the host, port, audience, and how tokens are signed. Once you mint a token, the snippets include it, and until then they show the command that mints one.

Under the app's id, an app's entry shows what its app spec declares: its validators, each linking to its own entry; its parties, with their ids, variables, and placeholders; and its users.

**In your project**, under the entry you picked, gives the same values from the command line. It covers the whole network's `.env`, the app's part of it with `--app`, a template, and a token for one of the validator's users.

The page address follows what you picked, so you can share a link to it. A validator's address is `/connect/units/<id>`, an app's is `/connect/apps/<id>`, and `/connect` opens the first validator in the list.

**Download .env** and **Download env.json** in the header save the variables and the contract for the whole network, the same output as `env --format dotenv` and `env`. With the app filter on, they save only the selected apps' part, meaning their validators and their entries in `apps`, as `<network>-<app>.env` and `env-<app>.json`. Both files hold admin tokens. A browser saves the first file as `<network>.env`, so rename it to `.env`.

The snippets call two JSON Ledger API paths: `GET /v2/state/ledger-end`, which any user may call, and `GET /v2/users/<user>/rights`, which a user may call for itself.

## A backend

A backend runs on your machine, so it can hold a token. Give it its values through a template:

```text
LEDGER_URL={{ units.bank-a.endpoints.json-api }}
LEDGER_TOKEN={{ token bank-a alice-app }}
ALICE={{ units.bank-a.parties.alice }}
```

```sh
sandtable env --template backend.env.tmpl --out .env --root my-net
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

You can do the same with the `.env` from `--format dotenv`, which uses the `SANDTABLE_*` names, and a token from `sandtable token`.

## A browser UI through a dev-server proxy

A page in a browser should not hold a ledger token. It has three ways to reach the ledger without one:

- **Through your backend**, which holds the token, as [above](#a-backend).
- **Through a wallet.** A dApp built on the dApp SDK, or another CIP-103 client, connects to [Sandtable's wallet](wallet.md), which acts as your seeded parties and runs each transaction only after you approve it.
- **Through its dev server**, while you develop it, as this section shows.

Let the dev server add the token as it forwards the UI's ledger calls. The page then calls relative paths on its own origin, so it never sees a token.

With Vite, write the values to `.env.local`, which Vite reads and Vite's own `.gitignore` leaves out. Vite shows a page only the variables that start with `VITE_`, so the token stays in the dev server:

```text
LEDGER_URL={{ units.bank-a.endpoints.json-api }}
LEDGER_TOKEN={{ token bank-a alice-app }}
VITE_ALICE_PARTY={{ units.bank-a.parties.alice }}
```

```sh
sandtable env --template ui.env.tmpl --out .env.local --root my-net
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

> **Note** The proxy belongs to your dev server and you configure it, so Sandtable does not check this setup. The token in `.env.local` carries alice-app's rights, so keep the file out of git.

## Agents

An agent connected over [MCP](../agents/mcp.md) gets the same values. `network_env` returns the contract as JSON, or, with `format`, as the dotenv file or shell lines. `mint_token` mints a token for a user on a unit, and only agents with operate access are offered it.
