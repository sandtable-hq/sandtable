# Using the API

The daemon's control API is JSON over HTTP on 127.0.0.1, with live updates as Server-Sent Events. The web UI and the CLI use nothing else, so anything they do, a script can do. [Routes and events](routes.md) lists every route.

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

It removes the file when it stops. A script can read it:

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
- It reaches a browser only in the fragment of the address the daemon prints, `#token=…`, which browsers never send to a server. Never put it in a query string.
- A missing or wrong token answers `401` with the code `unauthorized`. Retrying does not help.
- An agent sends its own token instead, never the session token. It reaches only the routes its access allows, and any other answers `403` with the code `forbidden`. `GET /api/access` says who a token belongs to. See [Agent access and tokens](../agents/access.md).

The daemon also checks where a request comes from:

- **Host** must be `127.0.0.1:<port>` or `localhost:<port>`. This blocks DNS rebinding.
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
| `add-validator` | `id`, optional `connects` | Adds a validator |
| `remove-unit` | `id` | Removes a unit |
| `set-intent` | `id`, `intent`: `running`, `stopped`, or `offline` | Changes a unit's run intent. It goes into the plan, not the spec |
| `adopt-party` | `party`: a seed party | Adds a party to the spec's seed |
| `adopt-user` | `user`: a seed user | Adds a user to the seed, or merges its rights into the entry for the same user |
| `adopt-dar` | `dar`: a seed DAR | Adds a DAR to the seed, or adds validators to the entry for the same path |

Several changes in one request make one plan. Then approve exact steps of the plan, for its revision:

```sh
curl -s -X POST "$URL/api/plans/<plan id>/approve" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "specRevision": "<specRevision of the plan>", "steps": ["apply-1/shared:restart-hosts"] }'
```

A plan that deletes data must be approved up to and including its last destructive step. See [Plans and approvals](../concepts/plans.md#approving).

The network feature also has simpler routes for the same changes, such as `POST /api/network/validators` with `{ "ids": "bank-c,bank-d" }`, which read the current revision themselves. The CLI uses those.

## Values for your application

`GET /api/env` answers the connection contract: for every unit its kind, endpoints, party ids by alias, the users the spec seeds on it, and an admin token. `POST /api/tokens` mints a token for one ledger user on one unit:

```sh
curl -s -X POST "$URL/api/tokens" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "unit": "bank-a", "user": "alice-app" }'
```

```json
{ "unit": "bank-a", "user": "alice-app", "audience": "https://canton.network.global", "token": "eyJhbGciOiJIUzI1NiIs…" }
```

An agent needs operate access for it, because a token carries the user's rights. A unit that does not exist, or is not created yet, answers `404`; one without a Ledger API answers `400`. The contract's fields, and the same values as variables and templates, are in [Connect your app](../apps/connect.md).

## An example's apps

`GET /api/apps` lists the example's apps, each with its address and its gateway's status, and whether the example is approved as it is now. `GET /api/apps/review` answers the review, with the `fingerprint` to approve. `POST /api/apps/approve` with `{ "fingerprint": "<the review's>" }` approves it; if the example changed since the review, it answers `409` (`stale-revision`) and approves nothing. Approving is for your session only, never an agent. The app gateways are not part of this API: each listens on its own port. See [Open an example](../apps/open.md).

`GET /api/apps/guide` answers the example's guide: its text, its steps, the step started last, each started step's mark, and how many updates each validator received since. `POST /api/apps/guide/steps/<step>/start` starts a step and answers the same; it is a change, so an agent needs operate access. `GET /api/apps/calls` answers the ledger calls the apps made through their gateways, newest first; `?app=<id>` keeps one app's. The topics `apps/guide` and `apps/calls` carry the same as they change. See [Follow a guide](../apps/guide.md) and [the call log](../apps/open.md#the-call-log).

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

`details`, when present, says more: for `invalid-request` and `invalid-spec`, a list of `{ path, message }`. The codes and their statuses are in [Routes and events](routes.md#error-codes). A client should stop retrying on `unauthorized` and `forbidden-origin`.

## The event stream

`GET /api/events` is a Server-Sent Events stream. It needs the token header too, so a browser's `EventSource`, which cannot send headers, will not do: read it with a streaming `fetch`.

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
- Then every event: `network`, `plan`, and `env` carry the whole snapshot, plan, or connection contract each time it changes, and feature topics, named `<feature>/<name>`, say what changed. The topics are in [Routes and events](routes.md#event-topics).
- A comment line every 15 seconds keeps the connection open.
- While a stream is open, the daemon derives status every 5 seconds and sends it when it changed.
- Messages carry no ids. After reconnecting, read `GET /api/network`, `GET /api/plans`, and `GET /api/env` again in case you missed something.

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

The request and response types are TypeScript in the repository: the core's in `packages/model/src/api.ts`, `network.ts`, `env.ts`, and `plan.ts`, each feature's in `features/<name>/shared`. One route declaration there serves the daemon, the web UI, and the CLI.
