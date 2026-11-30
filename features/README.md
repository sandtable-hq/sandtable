# features

One folder per feature. Each holds everything for that feature: control API routes, background collectors, and the UI panel.

| Folder | Purpose | Milestone |
| --- | --- | --- |
| `network/` | Network view: add, park, bring back, take offline, remove units. Plans and approvals. Logs, endpoints, tokens. `workbench env` | M1 |
| `deploy/` | DAR upload, command submission, later script runner and watch mode | M2 |
| `ledger/` | Update list, view per party and per validator, transaction tree, active contracts, later the privacy view | M2 |
| `topology/` | Party hosting and the vetting matrix from the Ledger API. From M3, synchronizer members and the transaction timeline from the Admin API | M2 |
| `permissions/` | Users, rights, auth modes | M3 |
| `synchronizers/` | Add synchronizers, a canvas to draw and delete links, reassignment | M4 |
| `traffic/` | Measured, estimated, and projected traffic. Scenario runner | M5 |

Every feature has three entry points:

```
features/<name>/
  shared/    route and data types. No Node imports, no browser imports
  server/    exports a ServerModule: routes, collectors. Loaded only by the daemon
  web/       exports a WebModule: nav item and screen. Loaded only by the web app
```

Rules:

- `web/` and `server/` never import each other. Both may import `shared/`.
- A feature does not import another feature. What features share lives in `packages/services` and arrives through the feature's context.
- Features reach nodes only through `packages/canton-client`. A vertical adds its own adapter files there.
- Routes live under `/api/<name>`. A feature describes its CLI commands in `shared/`, and the CLI builds its command table from them.
- A collector reports its state. Data from a collector that is not live is shown with that state, and a failed read is unknown, never absent.

Each feature is owned by its vertical in workstream G.
