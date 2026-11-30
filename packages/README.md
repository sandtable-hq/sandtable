# packages

Shared libraries. Each is an npm workspace that exports its TypeScript sources.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `contracts/` | Spec, lock, state, and stack manifest schemas. The domain model. The `UnitKind`, `Layout`, `ServerModule`, `WebModule`, step, and service interfaces. Control API types. Everything depends on this and it depends on nothing | Shared, reviewed changes only |
| `runtime/` | Drives `docker compose` for one project at a time: lifecycle, merged config, logs, container stats, pre-flight checks, discovery by label, cleanup | B |
| `canton-client/` | The only code that speaks Canton and Splice wire formats. Ledger API over JSON, Admin API over gRPC, Splice apps over HTTP. Returns domain model types. Every call takes an explicit actor | C for transports and conventions. Each feature vertical owns its own adapter files |
| `services/` | The operation engine, and the application services that features share: network, identity, ledger, packages, collectors. Features receive them through a context | D for the core. Each feature vertical owns its own additions |
| `store/` | The state file, the append-only journal, and the in-memory indexes | D |
| `ui/` | In-house UI components, network canvas, and charts on native elements and SVG | F |
| `testkit/` | Fixture daemon, fake Compose driver, fake adapters, fixture recorder | H |

Import direction: `contracts` is imported by all. `runtime`, `canton-client`, `store`, and `ui` do not import each other. `services` may import `canton-client`, `store`, and `runtime`. `testkit` may import anything and is imported only by tests.
