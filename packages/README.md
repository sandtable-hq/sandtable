# packages

Shared libraries. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `contracts/` | NetSpec and StackManifest schemas, domain model, `UnitKind` and `FeatureModule` interfaces, control API types. Everything depends on this and it depends on nothing | Shared, reviewed changes only |
| `runtime/` | Drives `docker compose` for one unit at a time: lifecycle, health, logs, ports, shared network | B |
| `canton-client/` | The only code that speaks Canton and Splice wire formats. Ledger API over JSON, Admin API over gRPC, Splice apps over HTTP. Returns domain model types | C |
| `store/` | In-memory indexes behind a small interface, rebuilt from the nodes on daemon start | D |
| `ui/` | In-house UI components, network canvas, and charts on native elements and SVG | F |

Allowed import direction: `contracts` is imported by all. `runtime`, `canton-client`, `store`, and `ui` do not import each other.
