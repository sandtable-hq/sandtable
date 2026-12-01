# @sandtable/daemon

The control plane (PLAN.md sections 9, 10.6, and 12): one HTTP server on 127.0.0.1 per network. It serves the control API, the event stream, every feature's routes, and the built web app. It wires packages together and holds no logic of its own. Workstream D.

```
node apps/daemon/src/main.ts [--spec <file> | --root <dir>] [--port <n>] [--dev-origin <origin>] [--offline]
```

`--spec` names the spec file, and its folder is the project directory. `--root` names the project directory, whose `sandtable.json` is the spec. Without either, the current directory. `--port 0`, the default, picks a free port. The session token is `SANDTABLE_SESSION_TOKEN` when that is set (at least 16 characters), and a new random one otherwise. On start the daemon prints `http://127.0.0.1:<port>/#token=<token>` and writes the port and token to `.sandtable/<network>/daemon.json` (owner-only) for the CLI. It removes the file when it stops. A project that still has a `.workbench/` folder from before the project was named Sandtable, and no `.sandtable/`, gets a notice that its old network is not managed.

`main.ts` wires the real implementations:

| Part | From |
| --- | --- |
| Layout | `layouts/shared` |
| Unit kinds | `units/sv` and `units/validator`, keyed by kind |
| Runtime driver | `packages/runtime`'s Compose driver |
| Node access | `packages/canton-client`'s `createNodeAccess`. A unit's endpoints are its kind's port bindings for its port block, on 127.0.0.1, looked up in memory on every request. The SV's APIs are those of the spec's sv unit |
| Tokens | `signToken`, with upstream LocalNet's audience: for the admin user in `/api/env` and `env.json`, and for any user from `POST /api/tokens` |
| Stack | `stacks/<id>.json`. Its pinned upstream files are fetched into `.sandtable/cache/upstream/<stack>/` and checked against the manifest; `--offline` only checks them. A file that cannot be fetched is reported and the daemon starts anyway |
| Features | Every `features/<name>/server/index.ts` |

## Building one

`createDaemon(deps)` takes everything as a dependency: the project directory, the layout, the unit kinds, the runtime driver, node access, token minting, a stack loader, where upstream files are, and the feature modules. Node access may be given as a function of the network's lookups (`endpoints(unit)`, `svUnit()`, `units()`), because those exist only once the network is open. Tests pass fakes: `test/e2e.test.ts` runs the real layout and unit kinds over the testkit's fake driver and fake nodes, on the `minimal` and `ten-validators` presets, through HTTP. `start()` reads the spec for the network name, takes the guard on `.sandtable/<network>/daemon.lock`, opens the `NetworkController` (which resumes an interrupted operation), mounts the routes, listens, and writes `daemon.json`. `stop()` undoes each.

## See it without Docker

`npm run demo` runs `testing/demo.ts`: `createDaemon` with the real shared layout, unit kinds, and feature modules (discovered as `main.ts` does), on the testkit's `FakeRuntimeDriver` with `FakePostgres`, `FakeNodeAccess`, and `FakeAdmin`, linked so nodes answer while their hosts run. It needs no Docker and no network.

```
npm run demo [-- --scenario busy] [--port 4600] [--dev-origin http://127.0.0.1:5173] [--still]
```

| File | Does |
| --- | --- |
| `testing/project.ts` | A temporary project: the sv unit `global`, validators `bank-a`, `bank-b`, and `issuer`; alice, bob, and carol, one on each; four seed users; and the DAR from `fixtures/<stack>/dars` that has templates, seeded on every validator. The fixtures' protos go into the proto cache, where the deploy feature reads DAR types |
| `testing/world.ts` | The fakes and what links them: what Compose would resolve for the written configuration (as `test/e2e.test.ts` does), validator apps onboarding with the secrets in state, host memory and log lines, and the Admin API's topology stores kept in step with the Ledger API. The SV's nodes take a change up at once, validators 2 seconds later, `issuer` 15 seconds later, so the timeline shows changes propagating |
| `testing/activity.ts` | The ledger: the SV's `ValidatorOnboarding` contracts from the lifecycle DAR, matched as validators join; carol issuing shares and cash; alice and bob proposing, accepting, rejecting, and withdrawing trades that carol settles, each validator seeing only its parties' events; a dividend; private notes. The trading package, `demo-trade`, is made up: the nodes list it, but no DAR describes it |
| `testing/demo-daemon.ts` | `startDemo`: plans and approves the network from the spec through HTTP, as the CLI does. Then it adds a party (`dave`) and a second DAR through the deploy feature, the validators' wallet users and an `ops-dashboard` user on the nodes, revokes a right the spec declares, runs the activity, and waits until the ledger collectors are live. `--scenario busy` then parks `issuer` and leaves a plan that adds `bank-c` waiting for approval |
| `testing/demo.ts` | The command: prints the URL with the token, the dev server's command, and the CLI's `--root`. Every 20 seconds a little more trading happens, unless `--still`. Ctrl-C stops the daemon and removes the folder |
| `testing/demo.test.ts` | Starts both scenarios and reads every screen's routes |

The daemon serves `apps/web/dist` when it exists. Otherwise, start the web dev server against it: the demo allows its origin, `http://127.0.0.1:5173`, by default.

```
SANDTABLE_DAEMON_URL=http://127.0.0.1:4600 npm run dev -w apps/web
```

What it does not show: anything about real nodes, images, or Compose (the fakes say nothing about them); traffic, which no screen reads yet; a "not linked then" cell in the privacy view, since every validator joins before the first transaction; and reassignments or a second synchronizer.

## Security

- Listens on 127.0.0.1 only.
- Every `/api` request, the event stream included, needs `Authorization: Bearer <token>`. The token is random per start and compared in constant time. It reaches the browser only in the URL fragment.
- A request may carry an agent's token instead, which a module's `credentials` recognize (the agents feature issues them). The agent is held to its access: `read` reaches routes whose access is `read`, `operate` also those whose access is `change`, and neither reaches a route declared `session` (model `ROUTE_ACCESS`, `callerMay`). A refused call is `403 forbidden`. A module whose check throws, or answers an unknown access level, lets nobody in. Every change an agent makes is logged as `agent <name>: <method> <path>`. `GET /api/access` answers who the token belongs to.
- The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, which blocks DNS rebinding.
- An `Origin` header, when present, must be the daemon's own origin or the one `--dev-origin`. A missing Origin is accepted: same-origin GETs and the CLI send none, and the token still guards the route. No CORS headers are ever sent.
- The built web app (`apps/web/dist`) is served without the token, because a browser's first load cannot send a header. It holds no secrets. Unknown paths without an extension fall back to `index.html`; paths outside the folder are refused.

## Routes

| Route | From |
| --- | --- |
| `coreRoutes` in the model | `src/core-routes.ts`, bodies checked with `ChangeRequestSchema`, `ApprovalSchema`, `DecisionSchema`, and `TokenRequestSchema` |
| `GET /api/env` and `POST /api/tokens` | The connection contract (model `env.ts`) and a Ledger API token for a user on a unit that has a Ledger API. The token route's access is `change`: it hands out that user's rights, so an agent needs operate access |
| `GET /api/events` | Server-Sent Events. Starts with the current `network` snapshot and the open plan, then every `network`, `plan`, `env`, and feature event. A comment every 15 seconds keeps it open. While a stream is open, status is polled every 5 seconds and published when it changed |
| `/api/<feature>/...` | Each `ServerModule`. Discovered by `discoverServerModules(featuresDir)` from `features/<name>/server/index.ts`, whose default export's `name` must be the folder name. Mounting refuses a route outside `/api/<name>`, two modules with one name, and two routes a request could match both |

The network's `NetworkController` keeps `.sandtable/<network>/env.json`, owner-only and replaced atomically, with what `GET /api/env` answers: once the network exists at start, after every plan that finishes, soon after every step, and with every status poll. It writes, and publishes the `env` topic, only when the env changed. Before the network is created there is no file.

Request bodies are JSON, checked with the route's `body` schema; a failure answers `invalid-request` with each problem's path. Bodies are limited to 1 MiB, except `POST /api/deploy/dars` at 48 MiB, because DARs travel base64.

A feature's context has the network service, node access, the collector service, an event publisher that only publishes on `<feature>/<name>` topics, a log, and `paths` (`specDir`, `stateDir`). Every feature shares one collector service. Collectors start once the daemon listens, each with its own report into that service, and their signal aborts when the daemon stops. A collector follows the network with `ctx.network.subscribe`; while anything follows it, status is derived every `pollIntervalMs` (5 seconds by default). A collector whose `start` throws is logged and left out of the service.

## Errors

Every failure answers `{ "error": { "code", "message", "details"? } }`:

| Code | Status |
| --- | --- |
| `unauthorized` | 401 |
| `forbidden-origin` | 403 |
| `not-found` | 404 |
| `invalid-request` | 400 |
| `stale-revision`, `busy` | 409 |
| `invalid-spec` | 422 |
| `node-unreachable` | 502 |
| `internal` | 500 |

An error named `ServiceError`, `RouteError`, or `ApiError` with one of these codes answers with it. A `NodeError` maps by reason: unreachable to `node-unreachable`, not-found to `not-found`, rejected and conflict to `invalid-request`, the rest to `internal`. Anything else is `internal` and is logged.
