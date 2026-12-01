# features/apps

Apps: each app an example declares in its spec, served on its own loopback port by an app gateway that passes its ledger calls on with tokens for the users it declares and logs them, after the person reviews and approves what the example brings; the example's guide, in a panel beside every screen; and the Examples view, which lists the examples the person opened and prepares another one without starting it. Phases A2, A3, and A4 of milestone A (PLAN.md section 18). The user documentation is `docs/site/apps/open.md` and `docs/site/apps/guide.md`.

## What it offers

- **The Apps screen** (`/apps`, right after Connect): each app with its title, status, address and an **Open** button, UI folder, validators, and users; whether the example is approved and what changed since; each app's calls; and the review, with **Approve and serve**, which says what approving does before it runs.
- **The Examples view** (`/apps/examples`, a tab of the Apps screen): the recent examples from the Sandtable home, the current one marked, each with where it came from and the command that opens it with a copy button; and a field that prepares a git URL, a spec URL, or a folder: cloned or downloaded into the home (`@sandtable/home`), its files named by URL checked, and its review shown, read only. It says that one network runs at a time and that switching is Ctrl-C in the terminal running `sandtable open`, then the command.
- **The guide panel**: the web module's `panel` (model `PanelDef`), **Guide** in the sidebar when the spec names a guide.
- **CLI:** `sandtable apps`, `apps review`, `apps guide`, `apps guide start <step>`, and `apps calls [app]`, from `cliCommands`. `sandtable open` and `sandtable check` are the CLI's own commands (`apps/cli/src/open.ts`): `open` reads this feature's routes, and `check` runs this feature's `exampleChecks` (model `ExampleCheck`), which warn about guide links that lead nowhere.
- **Routes** under `/api/apps`: the list, the review, the guide, and the calls, for any caller that may read; `POST /api/apps/guide/steps/:step/start`, a change; `POST /api/apps/approve`, `GET /api/apps/examples`, and `POST /api/apps/examples/prepare`, for the person's session only.
- **Topics** `apps/apps` (the list, each time it changes), `apps/guide` (the guide, each time it changes), and `apps/calls` (each call).

## The gateway

`server/gateway.ts`, one per app, on `127.0.0.1` at the port the lock gives the app (the services' planner assigns it, model `lock.ts`):

- `/` and every other path: the UI folder's files, with content types, a folder's own `index.html`, and `index.html` for a path without an extension that matches no file. A path that leaves the folder, or passes a symbolic link, is never served. A file is served only when its sha256 is the one approved.
- `GET /sandtable/app.json`: the network, the app's units with their parties by alias, and its users with their seeded rights (`server/app-json.ts`). No secret.
- `ANY /sandtable/ledger/<unit>/<user>/<path>`: proxied over `node:http` to the unit's JSON Ledger API, bodies streamed both ways, with `Authorization: Bearer <token>` from `ctx.network.token`. Cookies, the page's own `Authorization`, `Origin`, `Referer`, and `Sec-Fetch-*` are not forwarded, and `Set-Cookie` is not answered: every port of 127.0.0.1 shares cookies. WebSocket upgrades are passed through the same way, with the token also as the subprotocol `jwt.token.<token>` next to `daml.ws.auth`, as the JSON Ledger API asks (docs.canton.network, JSON Ledger API, "Auth via WebSockets"); the page gets back only a subprotocol it offered.
- Refused with `{ "error": { "code", "message" } }`: a unit not in the app's `on` (404), a user it does not declare (403), a unit not created, parked, or not answering (502, naming the unit and its address).
- Who may call it: the `Host` header must name the gateway, so a dev server forwards with `changeOrigin`. Under `/sandtable/`, a request is refused only when a browser sends it from elsewhere: an `Origin` that is not on loopback, or a `Sec-Fetch-Site` other than `same-origin` or `none`. So web pages elsewhere, and other apps' pages (which the browser marks `same-site`), cannot act as this app's users, while a dev server on loopback that forwards `/sandtable` is let through whatever its port.
- Until the example is approved as it is now, every path answers 403: a short HTML page outside `/sandtable/`, the JSON error under it.

Every call under `/sandtable/ledger/`, passed on or refused, WebSockets included, is recorded once its answer ends (`server/calls.ts`): time, user, unit, method, path without its query, status, duration, a submission's commands (template, choice, and the size of their arguments), a success's update id and offset, and a failure's error as the node gave it (JsCantonError's `code` and `cause`, or its plain text) or the gateway's own refusal. The gateway keeps a copy of a submission's body, and of a submission's or a failure's answer, up to 256 KiB, while they stream past, and reads it gzip, deflate, or brotli as the node sent it. No token and no argument is recorded. `CallLog` keeps the last 500 per app in memory and publishes each on `apps/calls`.

Gateways follow the network (`server/apps.ts`): on every network snapshot, and every 15 seconds, the service opens a gateway for each app whose port the lock records and whose units all exist, and closes those that no longer qualify. A port another program holds is reported and tried again. The daemon starts this as the module's service (model `ServiceDef`) and waits for every gateway to close when it stops.

## Review and approval

`server/review.ts` reads the example: its units, each DAR's sha256 and main package from its manifest (`@sandtable/dar`), each app's UI folder (files, size, symbolic links, never followed), its parties and users with their rights in words, and its guide. Files are hashed with a cache keyed by size, modification time, and inode (`server/files.ts`), so the gateway can ask again every second at little cost. A UI folder holds at most 5,000 files and 256 MiB.

The fingerprint is the sha256 of the canonical JSON of its entries: `spec` (the spec's revision, so reformatting changes nothing, and which holds every URL and sha256 the spec names), `dar:<path or URL>`, `ui:<folder>/<file>`, and `guide:<path or URL>`. A file that is missing or cannot be read is a problem with its path in the spec, and the fingerprint is then unknown, which cannot be approved.

A file the spec names by URL (phase A4) is read from its checked copy in the example's folder, `.sandtable/_downloads/<sha256>`, which `sandtable open`, `sandtable check`, and preparing put there (`@sandtable/home` `ensureDownloads`); the folder of an unpacked UI archive is what the gateway serves. The review says where each came from: a DAR's `url` and the `expectedSha256` the spec gives, an app's `archive`, the guide's `url`. A DAR whose bytes differ from the sha256 its entry gives, by path or by URL, is a problem at `seed.dars.N.sha256`. A copy that is missing says it has not been downloaded yet.

Approving takes the fingerprint the person saw; a different one now is `stale-revision`. It writes `.sandtable/<network>/trust.json`, owner-only, replaced whole: the fingerprint, when, and the entries, so a later change is named ("UI file ui/app.js"). A file that cannot be read approves nothing and is never overwritten.

## The guide

The spec's `guide` names a Markdown file (`shared/guide.ts`): its `#` heading is the title, the text before the first `##` the introduction, and every `##` a step, whose id is its heading's anchor. `server/guide.ts` reads it as data: a regular file inside the spec's folder (`fileInside`, so no symbolic link), at most 512 KiB, UTF-8. Nothing renders HTML from it: the panel parses it with `@sandtable/markdown`, which keeps HTML as text, and renders the tree with the kit's `Markdown`.

Starting a step records its mark: the `lastOffset` each unit's `updates` collector reports (`CollectorService.status()`); a unit whose collector has read nothing has none. Marks and the current step live in `.sandtable/<network>/guide.json` (`server/marks.ts`), owner-only, replaced whole, written one at a time; a file that cannot be read starts nothing and is never overwritten. What changed since a mark is counted from `CollectorService.headers` per unit, "at least" when the index starts after the mark or the count reaches 1000, and unknown when no collector reports the unit. The service looks again every 2 seconds and publishes on `apps/guide` when the answer differs.

Links (`resolveGuideLink`): `sandtable:<path>` is a screen path the panel navigates to; `since=step` becomes `after=<the step's mark of the unit the path names>` (after `/units/`, or `unit=`), or is dropped; `sandtable:app/<id>` is the app's address, opened in a new tab; `http`, `https`, and `mailto` open in a new tab; anything else is text. `guideLinkProblems` checks links against the screens Sandtable ships (`SANDTABLE_SCREENS`, which a test compares with the web modules' nav paths) and the spec's apps, units, and party aliases.

The panel (`web/GuidePanel.tsx`, logic in `web/guide-view.ts`) opens the current step, or the first not started. Opening a step that has no mark starts it; **Start again** moves the mark. It says when the example is not approved, since its app answers only then.

## Files

| File | Holds |
| --- | --- |
| `shared/types.ts` | `AppJson`, `AppInfo`, `AppList`, `Review`, `ApprovalInfo`, `ApproveRequestSchema`, `GuideAnswer`, `GuideMark`, `GuideChange`, `AppCall`, `CallLogAnswer` |
| `shared/routes.ts`, `shared/cli.ts`, `shared/gateway.ts` | Routes and topics, CLI commands and `exampleChecks`, the gateway's paths and its refusal message |
| `shared/guide.ts` | The guide's steps, its links and `since=step`, and the checks for authors |
| `server/apps.ts` | `AppsService`: the review, the approval, the list, and the gateways that follow the network |
| `server/gateway.ts` | One app's gateway |
| `server/review.ts`, `server/files.ts`, `server/trust.ts`, `server/app-json.ts` | The review and fingerprint, hashing, safe paths, and replacing a state file whole, the approval file, `app.json` |
| `server/calls.ts` | The call log, and reading a call's commands, outcome, and error |
| `server/guide.ts`, `server/marks.ts` | The guide service, and the marks file |
| `server/examples.ts` | `ExamplesService`: the recent list, and preparing an example, with the home from `SANDTABLE_HOME` or `~/Sandtable` unless the module is given one |
| `web/` | The Apps screen, its Examples view, the review both share (`ReviewBody.tsx`), and the guide panel; `web/view.ts`, `web/examples-view.ts`, and `web/guide-view.ts` hold what they say, tested without a browser |
