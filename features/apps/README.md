# features/apps

Apps: each app an example declares in its spec, served on its own loopback port by an app gateway that passes its ledger calls on with tokens for the users it declares, after the person reviews and approves what the example brings. Phase A2 of milestone A (PLAN.md section 18). The user documentation is `docs/site/apps/open.md`.

## What it offers

- **The Apps screen** (`/apps`, right after Connect): each app with its title, status, address and an **Open** button, UI folder, validators, and users; whether the example is approved and what changed since; and the review, with **Approve and serve**, which says what approving does before it runs.
- **CLI:** `sandtable apps` and `sandtable apps review`, from `cliCommands`. `sandtable open` and `sandtable check` are the CLI's own commands (`apps/cli/src/open.ts`): `open` reads this feature's routes.
- **Routes** under `/api/apps`: the list and the review, for any caller that may read; `POST /api/apps/approve`, for the person's session only.
- **Topic** `apps/apps`: the list, each time it changes.

## The gateway

`server/gateway.ts`, one per app, on `127.0.0.1` at the port the lock gives the app (the services' planner assigns it, model `lock.ts`):

- `/` and every other path: the UI folder's files, with content types, a folder's own `index.html`, and `index.html` for a path without an extension that matches no file. A path that leaves the folder, or passes a symbolic link, is never served. A file is served only when its sha256 is the one approved.
- `GET /sandtable/app.json`: the network, the app's units with their parties by alias, and its users with their seeded rights (`server/app-json.ts`). No secret.
- `ANY /sandtable/ledger/<unit>/<user>/<path>`: proxied over `node:http` to the unit's JSON Ledger API, bodies streamed both ways, with `Authorization: Bearer <token>` from `ctx.network.token`. Cookies, the page's own `Authorization`, `Origin`, `Referer`, and `Sec-Fetch-*` are not forwarded, and `Set-Cookie` is not answered: every port of 127.0.0.1 shares cookies. WebSocket upgrades are passed through the same way, with the token also as the subprotocol `jwt.token.<token>` next to `daml.ws.auth`, as the JSON Ledger API asks (docs.canton.network, JSON Ledger API, "Auth via WebSockets"); the page gets back only a subprotocol it offered.
- Refused with `{ "error": { "code", "message" } }`: a unit not in the app's `on` (404), a user it does not declare (403), a unit not created, parked, or not answering (502, naming the unit and its address).
- Who may call it: the `Host` header must name the gateway, so a dev server forwards with `changeOrigin`. Under `/sandtable/`, a request is refused only when a browser sends it from elsewhere: an `Origin` that is not on loopback, or a `Sec-Fetch-Site` other than `same-origin` or `none`. So web pages elsewhere, and other apps' pages (which the browser marks `same-site`), cannot act as this app's users, while a dev server on loopback that forwards `/sandtable` is let through whatever its port.
- Until the example is approved as it is now, every path answers 403: a short HTML page outside `/sandtable/`, the JSON error under it.

Gateways follow the network (`server/apps.ts`): on every network snapshot, and every 15 seconds, the service opens a gateway for each app whose port the lock records and whose units all exist, and closes those that no longer qualify. A port another program holds is reported and tried again. The daemon starts this as the module's service (model `ServiceDef`) and waits for every gateway to close when it stops.

## Review and approval

`server/review.ts` reads the example: its units, each DAR's sha256 and main package from its manifest (`@sandtable/dar`), each app's UI folder (files, size, symbolic links, never followed), its parties and users with their rights in words, and its guide. Files are hashed with a cache keyed by size, modification time, and inode (`server/files.ts`), so the gateway can ask again every second at little cost. A UI folder holds at most 5,000 files and 256 MiB.

The fingerprint is the sha256 of the canonical JSON of its entries: `spec` (the spec's revision, so reformatting changes nothing), `dar:<path>`, `ui:<folder>/<file>`, and `guide:<path>`. A file that is missing or cannot be read is a problem with its path in the spec, and the fingerprint is then unknown, which cannot be approved.

Approving takes the fingerprint the person saw; a different one now is `stale-revision`. It writes `.sandtable/<network>/trust.json`, owner-only, replaced whole: the fingerprint, when, and the entries, so a later change is named ("UI file ui/app.js"). A file that cannot be read approves nothing and is never overwritten.

## Files

| File | Holds |
| --- | --- |
| `shared/types.ts` | `AppJson`, `AppInfo`, `AppList`, `Review`, `ApprovalInfo`, `ApproveRequestSchema` |
| `shared/routes.ts`, `shared/cli.ts`, `shared/gateway.ts` | Routes and topic, CLI commands, the gateway's paths and its refusal message |
| `server/apps.ts` | `AppsService`: the review, the approval, the list, and the gateways that follow the network |
| `server/gateway.ts` | One app's gateway |
| `server/review.ts`, `server/files.ts`, `server/trust.ts`, `server/app-json.ts` | The review and fingerprint, hashing and safe paths, the approval file, `app.json` |
| `web/` | The Apps screen; `web/view.ts` holds what it says, tested without a browser |
