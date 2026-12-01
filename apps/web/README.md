# @sandtable/web

The web shell: a Vite and React app that mounts feature panels and talks only to the control API. Owned by workstream F.

Every type, route, and constant it shares with the daemon and with features comes from `@sandtable/model`: the routes in `coreRoutes`, `pathOf`, the token header, the event stream path and topics, the error body and its codes, `NetworkSnapshot`, `Plan`, `Approval`, the status vocabularies, `WebModule`, and `WebContext`.

## Run without a daemon

From the repository root, after `npm install`:

```sh
npm run dev -w apps/web
```

This serves http://127.0.0.1:5173 on loopback. With no daemon configured, the shell runs on an in-page mock of the control API (`src/mock`): an SV, four validators in mixed states, two departed validators, and a pending plan that adds a validator and restarts the shared processes. Approving the plan plays it out in about ten seconds: the units in the shared processes show `restarting` next to their status, memory turns unknown while the processes restart, and the new validator joins. Reloading the page starts the mock over. A banner says when the data is mock data. The theme switch at the foot of the sidebar picks the system's choice, light, or dark.

The mock answers every core route in `coreRoutes`, including `POST /api/network/changes` for `add-validator`, `set-intent`, and `remove-unit`. It checks request bodies with the model's own schemas and answers failures with the model's error body. Like the daemon, it plans from every change in the spec that has not run: a new change cancels the plan that waits and makes one plan for all of them, with one restart, and cancelling a plan leaves its change in the spec, so `POST /api/plans/from-spec` plans it again. A running plan can be cancelled until its restart starts. A unit's logs are a few minutes of made-up lines that grow while the page is open.

## Run against a daemon

The daemon accepts requests only from its own origin. In development the page comes from the Vite dev server, so the daemon must also allow that origin, which it does when started with `--dev-origin`:

1. Start the daemon with the dev server's origin. The dev server always uses port 5173, and fails rather than move to another port, so the origin is fixed:

   ```sh
   <daemon command> --dev-origin http://127.0.0.1:5173
   ```

2. Start the dev server and point it at the daemon's address:

   ```sh
   SANDTABLE_DAEMON_URL=http://127.0.0.1:<daemon port> npm run dev -w apps/web
   ```

3. The daemon prints an address that ends in `#token=<token>`. Open the dev server with the same fragment: `http://127.0.0.1:5173/#token=<token>`.

Vite forwards `/api` to the daemon, the event stream included. The browser sees one origin, so no cross-origin request is made. The proxy sets `Host` to the daemon's own address, which passes the daemon's `Host` check, and passes `Origin` on unchanged, which passes because of `--dev-origin`. Browsers send `Origin` only on requests that change something, such as `POST`; a same-origin `GET` has none. Checked on 2026-11-30 with a stand-in server behind the dev proxy: `Host` arrived as the daemon's address, `Origin` as `http://127.0.0.1:5173` on a `POST` and absent on the browser's `GET`s, and event stream messages arrived one by one, not buffered.

If the daemon refuses the tab, the shell shows a banner: the token is not accepted, or the origin is not allowed.

Without the dev server, the daemon serves the built UI itself from its own origin: `npm run build -w apps/web` writes `dist/`.

## Check

```sh
npx tsc -p apps/web            # the app, the kit, and the model it imports
npm run typecheck -w apps/web  # also the tests and vite.config.ts
npm test -w apps/web           # node:test, no browser
```

The root `npm test` runs these tests too. `npm run build -w apps/web` bundles the model's TypeScript sources and zod with the app. The mock is left out of production builds.

## How it is built

| Folder | What it holds |
| --- | --- |
| `src/router/` | A history router: path patterns, a store over `history.pushState` read with `useSyncExternalStore`, and `Link` |
| `src/data/` | The token, a typed `fetch` wrapper, an event stream reader, the cache, and `useQuery` |
| `src/app/` | The shell: services, layout, navigation, module registry, the core resources in the cache, theme, and the screen outlet |
| `src/mock/` | The in-page mock daemon, its data, and how it plans and plays out changes. Dropped from production builds |
| `src/dev/` | A gallery of the UI kit at `/kit`, in development only: every component in every variant and state |

**Layout.** `Shell.tsx` draws a 240px sidebar: the mark (`Mark.tsx`, inline SVG) and the product name, the modules in two sections with an icon each, and at its foot the network's name and layout, whether live updates arrive, memory as a meter, and the theme switch. The model's `NavItem` has no icon, so `nav-icons.ts` picks one by module name, then by path, with a neutral fallback. Under 900px the sidebar folds into a top bar with a menu. A module may offer a side panel (model `PanelDef`, the apps feature's guide): `SidePanel.tsx` draws a toggle under the navigation, or as an icon in the top bar under 900px, and the open panel beside the main area from 1200px and over it below, where Escape closes it. One panel is open at a time, kept in the tab's session storage, and it stays open across screens. Its availability check runs at the start and after each event on its topics; one that fails keeps the toggle. `panels.ts` holds this logic, tested without a browser. The content area holds the mock and refused-token notices and the screen, at most 1280px wide. `ScreenStates.tsx` draws a screen that is loading (skeletons), failed to load or render (an empty state with what failed and "Try again"), or a path no module owns. Screens build their own page from the kit, starting with `PageHeader`; `packages/ui/DESIGN.md` is the guide.

**Modules.** Every `features/<name>/web/index.ts` or `index.tsx` that default-exports a `WebModule<ComponentType<ScreenProps>>` (with `ComponentType<PanelProps>` as its second type when it offers a panel) is mounted, found by `import.meta.glob`. The model's `WebModule` is generic so the model has no React dependency; the shell's screen type is a React component that receives `ScreenProps` (`src/app/screen.ts`). A module owns the paths under `nav.path`. Its `screen()` is loaded the first time one of them opens, and receives `{ ctx, route }`. `ctx` is the model's `WebContext`: the API client, the event hub, the cache, `useQuery`, `useStreamState`, and `navigate`. `route.rest` is the path below the module's own, so a screen can route inside itself. The network screen, `features/network/web`, describes its own paths in its README.

**Token.** The daemon puts the session token in the URL fragment as `#token=<token>`, never the query string (PLAN.md section 12, and the model README's question 4). The shell reads it once, keeps it in session storage for this tab, never in local storage, and removes it from the address bar. A token in the query string is never used, and is removed from the address bar too. Every request, the event stream included, sends it as `Authorization: Bearer <token>` (`TOKEN_HEADER` and `tokenHeaderValue`). Without a token the shell shows how to get one. The mock's own token is kept in memory only, so it is never sent to a real daemon later.

**Requests.** `createApiClient` fills `:name` path parameters with `pathOf`, sends JSON, and turns failures into an `ApiError` with a status, a code, and the error body's `details`. The code is one of the model's `API_ERROR_CODES`, or one the client finds itself: `unreachable` (status 0), `bad-response` (not JSON, or not the expected shape), or `http-error` (no error body, or a code the model does not list). `unauthorized` and `forbidden-origin` mean retrying will not help.

**Events.** One stream, `EVENTS_PATH`, read with streaming `fetch` so the token can travel in a header. The parser follows the WHATWG event stream rules and handles messages split across chunks. The reader reconnects with doubling backoff, honors `retry`, and sends `Last-Event-ID`. A 401 or 403 stops it instead of retrying. The core topics in `CORE_TOPICS` carry full snapshots, which go straight into the cache under `CORE_QUERY_KEYS`. After a reconnect the core resources are loaded again, in case events were missed.

**Core resources.** `src/app/core-sync.ts` loads `/api/network` and `/api/plans` and checks them in full with the model's run-time schemas, `NetworkSnapshotSchema` and `PlanSchema`, before they reach a screen: every field, statuses and step states included. A field the model does not name is dropped. An answer that does not match is a `bad-response` error that names the first problem's path. Events on the `network` and `plan` topics get the same check, and one that does not match is dropped with a warning in the console.

**Cache.** One immutable entry per key, read with `useSyncExternalStore`. Concurrent loads of a key share one request. Data pushed by the event stream wins over a request that started before it. A failed refresh keeps the last data next to the error, and screens show it as the last known state: a failed read is unknown, never absent.

## The network screen

The network screen belongs to the network feature, in `features/network/web`. Its README says what the screen shows and which routes it calls. The mock covers every one of them.

The mock data is written by hand from PLAN.md, not recorded: real fixtures come from `packages/testkit`.

## Proposed changes to the model

The model now has `CORE_QUERY_KEYS`, `TOKEN_FRAGMENT_PARAM`, `API_ERROR_STATUS`, and run-time schemas for `NetworkSnapshot` and `Plan`, and says that a removed unit is listed only in `NetworkSnapshot.departed`. Nothing else is proposed now.
