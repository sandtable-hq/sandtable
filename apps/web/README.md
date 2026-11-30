# @canton-workbench/web

The web shell: a Vite and React app that mounts feature panels and talks only to the control API. Owned by workstream F.

## Run

From the repository root, after `npm install`:

```sh
npm run dev -w apps/web
```

This serves http://127.0.0.1:5173 on loopback. With no daemon configured, the shell runs on an in-page mock of the control API (`src/mock`): an SV, four validators in mixed states, and a pending plan that adds a validator and restarts the shared processes. Approving the plan plays it out in about ten seconds. Reloading the page starts the mock over. A banner says when the data is mock data. The theme switch in the top bar picks light, dark, or the system's choice.

Against a running daemon, once one exists:

```sh
WORKBENCH_DAEMON_URL=http://127.0.0.1:<port> npm run dev -w apps/web
```

Vite then sends `/api` to the daemon. Open the shell with the `#token=…` fragment the daemon prints. The daemon checks `Origin`, so it must allow the dev server's origin, or serve the built UI itself (`npm run build -w apps/web` writes `dist/`).

## Check

```sh
npx tsc -p apps/web            # the app and the kit it imports
npm run typecheck -w apps/web  # also the tests and vite.config.ts
npm test -w apps/web           # node:test, no browser
```

The root `npm test` runs these tests too.

## How it is built

| Folder | What it holds |
| --- | --- |
| `src/provisional-contracts.ts` | Every type shared with the daemon or features: resources, routes, events, `WebModule`, and the screen context. See Provisional below |
| `src/router/` | A history router: path patterns, a store over `history.pushState` read with `useSyncExternalStore`, and `Link` |
| `src/data/` | The token, a typed `fetch` wrapper, an event stream reader, the cache, and `useQuery` |
| `src/app/` | The shell: services, layout, navigation, module registry, theme, and the screen outlet |
| `src/mock/` | The in-page mock daemon and its data. Dropped from production builds |
| `src/demo/network/` | A stand-in network screen, until `features/network/web` exists |
| `src/dev/` | A gallery of the UI kit at `/kit`, in development only |

**Modules.** Every `features/<name>/web/index.ts` that default-exports a `WebModule` is mounted, found by `import.meta.glob`. A module owns the paths under `nav.path`. Its `screen()` is loaded the first time one of them opens, and receives `{ ctx, route }`. `ctx` holds the API client, the event hub, the cache, `useQuery`, `useStreamState`, and `navigate`. `route.rest` is the path below the module's own, so a screen can route inside itself. The network screen uses `/network/units/<id>` for the selected node.

**Token.** The daemon puts the session token in the URL fragment, never the query string (PLAN.md section 12). The shell reads it once, keeps it in session storage for this tab, and removes it from the address bar. Every request, the event stream included, sends it as `Authorization: Bearer <token>`. Without a token the shell shows how to get one.

**Requests.** `createApiClient` fills `:name` path parameters, sends JSON, and turns failures into an `ApiError` with a status and code. Status 0 means the daemon could not be reached.

**Events.** One stream, `GET /api/events`, read with streaming `fetch` so the token can travel in a header. The parser follows the WHATWG event stream rules and handles messages split across chunks. The reader reconnects with doubling backoff, honors `retry`, and sends `Last-Event-ID`. A 401 or 403 stops it instead of retrying. The core topics `network` and `plan` carry full snapshots, which go straight into the cache. After a reconnect the core resources are loaded again, in case events were missed.

**Cache.** One immutable entry per key, read with `useSyncExternalStore`. Concurrent loads of a key share one request. Data pushed by the event stream wins over a request that started before it. A failed refresh keeps the last data next to the error, and screens show it as the last known state: a failed read is unknown, never absent.

## Provisional

`packages/contracts` does not exist yet, so everything below lives in `src/provisional-contracts.ts` and changes when the contracts are drafted after the M0 spike:

- The shapes of `NetworkSnapshot`, `Plan`, `PlanStep`, `Approval`, and the error body.
- The routes `/api/network`, `/api/plans`, `/api/plans/:id/approve`, `/api/plans/:id/cancel`, and `/api/events`, and the event topics.
- The `Authorization: Bearer` header for the session token, and the `#token=` fragment format.
- `NavItem`, `Screen`, `ScreenProps`, and `WebContext`.
- No run-time validation of responses yet. Event data gets a shallow shape check.

`src/demo/network` is a stand-in for the network vertical's screen. The shell stops mounting it when a module named `network` exists under `features/`. The mock data is written by hand from PLAN.md, not recorded: real fixtures come from `packages/testkit`.
