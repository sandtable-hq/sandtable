# Using the API

The daemon's control API is JSON over HTTP on 127.0.0.1, with live updates as Server-Sent Events. The web UI and the CLI use only this API, so a script can do anything they do. [Routes and events](routes.md) lists every route.

## Where it is

The daemon listens on a free port of 127.0.0.1, or the one you give with `--port`. When it starts, it writes `.sandtable/<network>/daemon.json` in your project, readable by you only, with its address and session token:

```json
{
  "pid": 51212,
  "network": "minimal",
  "port": 52011,
  "url": "http://127.0.0.1:52011",
  "token": "Xr7…",
  "startedAt": "2026-12-01T10:54:02.192Z"
}
```

The daemon removes the file when it stops, and while the file is there, a script can read it:

```sh
URL=$(node -p 'require("./my-net/.sandtable/minimal/daemon.json").url')
TOKEN=$(node -p 'require("./my-net/.sandtable/minimal/daemon.json").token')
curl -s -H "Authorization: Bearer $TOKEN" "$URL/api/network"
```

## The session token

Every request under `/api`, the event stream included, needs the session token in a header:

```text
Authorization: Bearer <token>
```

- The token is random for each start of the daemon, unless you set `SANDTABLE_SESSION_TOKEN` to a value of at least 16 characters.
- The token reaches a browser only in the fragment of the address the daemon prints, `#token=…`, which browsers never send to a server. Never put it in a query string.
- A request with a missing or wrong token gets `401` with the code `unauthorized`, and retrying it does not help.
- An agent sends its own token instead, never the session token. The agent's token reaches only the routes its access allows, and any other route answers `403` with the code `forbidden`. `GET /api/access` says who a token belongs to. See [Agent access and tokens](../agents/access.md).

The daemon also checks where a request comes from:

- **Host** must be `127.0.0.1:<port>` or `localhost:<port>`, which blocks DNS rebinding.
- **Origin**, when a request has one, must be the daemon's own, or the one given with `--dev-origin`. Requests without an Origin, such as the CLI's and curl's, are accepted, and the token still guards them. The daemon sends no CORS headers, so a page on another site cannot call it.

## Requests

- Bodies are JSON, with `Content-Type: application/json`. Each route checks its body against a schema, and a body that does not match answers `400` with the code `invalid-request` and every problem with its path.
- Bodies are limited to 1 MiB, except a DAR upload, `POST /api/deploy/dars`, at 48 MiB, because DARs travel base64.
- Path parameters, written `:name` in the reference, are URL-encoded.
- The core owns `/api/network`, `/api/env`, `/api/tokens`, `/api/plans`, `/api/units/:id/logs`, and `/api/events`. Each feature owns the routes under `/api/<feature>`.

## Changing the network

A change names the spec revision it was made against, which `GET /api/network` returns as `specRevision`. The daemon writes the change into `sandtable.json` and answers with the plan for the new revision:

```sh
curl -s -X POST "$URL/api/network/changes" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "baseRevision": "1a8a9e2c…", "changes": [{ "op": "add-validator", "id": "bank-c" }] }'
```

| `op` | Fields | Does |
| --- | --- | --- |
| `add-validator` | `id`, optional `connects`, which can only name the synchronizer | Adds a validator to `sandtable.json`, as one that belongs to no app |
| `remove-unit` | `id` | Removes a unit |
| `set-intent` | `id`, `intent`: `running`, `stopped`, or `offline` | Changes a unit's run intent. It goes into the plan, not the spec |
| `adopt-party` | `party`: a seed party | Adds a party to the spec's seed |
| `adopt-user` | `user`: a seed user | Adds a user to the seed, or merges its rights into the entry for the same user |
| `adopt-dar` | `dar`: a seed DAR | Adds a DAR to the seed, or adds validators to the entry for the same path |

Several changes in one request make one plan. You then approve exact steps of that plan, for its revision:

```sh
curl -s -X POST "$URL/api/plans/<plan id>/approve" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "specRevision": "<specRevision of the plan>", "steps": ["apply-1/shared:restart-hosts"] }'
```

A plan that deletes data must be approved up to and including its last destructive step. See [Plans and approvals](../concepts/plans.md#approving).

The network feature also has simpler routes for the same changes, such as `POST /api/network/validators` with `{ "ids": "bank-c,bank-d" }`, which read the current revision themselves, and the CLI uses those.

## Values for your application

`GET /api/env` returns the connection contract, which gives every unit's kind, endpoints, party ids by alias, the users the spec seeds on it, and an admin token. `POST /api/tokens` mints a token for one ledger user on one unit:

```sh
curl -s -X POST "$URL/api/tokens" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "unit": "bank-a", "user": "alice-app" }'
```

```json
{ "unit": "bank-a", "user": "alice-app", "audience": "https://canton.network.global", "token": "eyJhbGciOiJIUzI1NiIs…" }
```

An agent needs operate access to mint a token, because a token carries the user's rights. The route answers `404` for a unit that does not exist or is not created yet, and `400` for a unit without a Ledger API. [Connect your app](../apps/connect.md) describes the contract's fields and gives the same values as variables and templates.

## Errors

Every failed request answers with a status and this body:

```json
{
  "error": {
    "code": "stale-revision",
    "message": "the spec changed since plan plan-ce72da3c0ca9 was made. Make a new plan"
  }
}
```

When `details` is present, it says more, and for `invalid-request` and `invalid-spec` it is a list of `{ path, message }`. [Routes and events](routes.md#error-codes) lists the codes and their statuses. A client should stop retrying on `unauthorized` and `forbidden-origin`.

## The event stream

`GET /api/events` is a Server-Sent Events stream. It needs the token header too, and a browser's `EventSource` cannot send headers, so read the stream with a streaming `fetch` instead.

```sh
curl -sN -H "Authorization: Bearer $TOKEN" "$URL/api/events"
```

```text
: connected

event: network
data: {"name":"minimal","instanceId":"net-05f7b61a4620", …}

event: plan
data: {"id":"plan-ce72da3c0ca9","state":"running", …}

: keep-alive
```

- A stream starts with the current network snapshot, and the open plan if there is one.
- After that, the stream sends every event. `network`, `plan`, and `env` carry the whole snapshot, plan, or connection contract each time it changes, and feature topics, named `<feature>/<name>`, say what changed. [Routes and events](routes.md#event-topics) lists the topics.
- A comment line every 15 seconds keeps the connection open.
- While a stream is open, the daemon derives status every 5 seconds and sends it when it has changed.
- Messages carry no ids, so after reconnecting, read `GET /api/network`, `GET /api/plans`, and `GET /api/env` again in case you missed something.

In JavaScript:

```js
const response = await fetch(`${url}/api/events`, {
  headers: { Authorization: `Bearer ${token}` },
});
const decoder = new TextDecoder();
for await (const chunk of response.body) {
  process.stdout.write(decoder.decode(chunk, { stream: true }));
}
```

## Types

The request and response types are written in TypeScript in the repository. The core's types are in `packages/model/src/api.ts`, `network.ts`, `env.ts`, and `plan.ts`, and each feature's are in `features/<name>/shared`. One route declaration there serves the daemon, the web UI, and the CLI.
