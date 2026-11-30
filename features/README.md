# features

One folder per feature. Each holds everything for that feature: control API routes, background collectors, and the UI panel. Each exports one `FeatureModule`.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `network/` | Network canvas: add, connect, start, stop, remove nodes. Logs, endpoints, tokens | G1 |
| `topology/` | Topology transactions and mappings per synchronizer and per node. Package vetting matrix | G2 |
| `permissions/` | Parties, hosting, users, rights | G3 |
| `ledger/` | Projections per party and per validator, transaction trees, privacy view, active contracts | G4 |
| `deploy/` | DAR upload, command submission, script runner, watch mode | G5 |
| `traffic/` | Per-transaction cost, member balances, estimates, scenario runner, projections | G6 |

Suggested shape inside a feature:

```
features/<name>/
  server/    routes and collectors
  web/       panel and its components
  index.ts   exports the FeatureModule
```

Rules:

- A feature does not import another feature.
- Features reach nodes only through `packages/canton-client`.
- Routes live under `/api/<name>`.
