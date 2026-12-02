# features

One folder per feature. Each holds everything for that feature: control API routes, background collectors, and the UI panel.

| Folder | Purpose | Milestone |
| --- | --- | --- |
| `network/` | Network view: add, park, bring back, take offline, remove units. Plans and approvals. Logs, endpoints, tokens | M1 |
| `connect/` | The Connect screen: per validator its endpoints, parties, users, a token for a user, and snippets; the network's `.env` and `env.json`. Only `web/`: its routes are the core's `GET /api/env` and `POST /api/tokens` | A1 |
| `deploy/` | DAR upload, command submission, later script runner and watch mode | M2 |
| `ledger/` | Update list, view per party and per validator, transaction tree, active contracts, later the privacy view | M2 |
| `topology/` | Party hosting and the vetting matrix from the Ledger API. From M3, synchronizer members and the transaction timeline from the Admin API | M2 |
| `apps/` | Apps: each app of the spec served on its own loopback port by a gateway that proxies its ledger calls with tokens for the users it declares, after the person reviews and approves the example. The Apps screen | A2 |
| `wallet/` | An optional CIP-103 wallet for the dApps you test: a remote wallet on its own loopback port that acts as the parties the spec seeds, with every connection and transaction approved on the Wallet screen | A |
| `agents/` | Agent access: a token per coding agent, read or operate, for the MCP server in `apps/mcp`. Revoking a token disconnects its agent | Agents |
| `permissions/` | Users and rights per validator, who can act or read as each party, and checks that show denied cases as denied. Auth modes other than upstream's come later | M3 |
| `synchronizers/` | Add synchronizers, a canvas to draw and delete links, reassignment | M4 |
| `traffic/` | Measured, estimated, and projected traffic. Scenario runner | M5 |

A feature has up to three entry points, and only those it needs:

```
features/<name>/
  shared/    route and data types. No Node imports, no browser imports
  server/    exports a ServerModule: routes, collectors. Loaded only by the daemon
  web/       exports a WebModule: nav item and screen. Loaded only by the web app
```

Rules:

- `web/` and `server/` never import each other. Both may import `shared/`.
- Tests next to web code (`web/**/*.test.ts`) are type-checked with Node types by `apps/web/tsconfig.node.json`, so pure view logic and its tests can live in `web/`.
- A feature does not import another feature. What features share lives in `packages/services` and arrives through the feature's context.
- Features reach nodes only through `packages/canton-client`. A vertical adds its own adapter files there.
- Routes live under `/api/<name>`. A feature describes its CLI commands in `shared/`, and the CLI builds its command table from them.
- A collector reports its state. Data from a collector that is not live is shown with that state, and a failed read is unknown, never absent.

Each feature is owned by its vertical in workstream G.
