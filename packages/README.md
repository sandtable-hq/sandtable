# packages

Shared libraries. Each is an npm workspace that exports its TypeScript sources.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `model/` | Spec, lock, state, and stack manifest schemas. The domain model. The `UnitKind`, `Layout`, `ServerModule`, `WebModule`, step, and service interfaces. Control API types. Everything depends on this and it depends on nothing | Shared, reviewed changes only |
| `runtime/` | Drives `docker compose` for one project at a time: lifecycle, merged config, logs, container stats, pre-flight checks, discovery by label, cleanup | B |
| `canton-client/` | The only code that speaks Canton and Splice wire formats. Ledger API over JSON, Admin API over gRPC, Splice apps over HTTP. Returns domain model types. Every call takes an explicit actor | C for transports and conventions. Each feature vertical owns its own adapter files |
| `services/` | The operation engine, and the application services that features share: network, identity, ledger, packages, collectors. Features receive them through a context | D for the core. Each feature vertical owns its own additions |
| `store/` | The state file, the append-only journal, and the in-memory indexes | D |
| `dar/` | Reads a DAR: its manifest, and the templates, choices, interfaces, and data types of each Daml-LF package, as the model's `DarContents`. Its own protobuf decoder and zip reader | M3 forms |
| `markdown/` | The Markdown parser of the docs site, which the UI kit's `Markdown` component renders: text to a tree, never HTML. Pure, no Node or browser imports | The docs site |
| `ui/` | In-house UI components, network canvas, and charts on native elements and SVG. Its `Markdown` component renders the parser's tree | F |
| `home/` | The Sandtable home, `~/Sandtable` or `SANDTABLE_HOME`: the DARs a spec names by URL, downloaded for `sandtable start` and `sandtable check`, checked against their sha256, and cached by checksum | A4, A6 |
| `install/` | Where Sandtable's own files are, in a checkout or in the npm package: the features, the entries of the daemon and MCP server, the web UI, stacks, presets, the samples, and the version | A5 |
| `testkit/` | Fixture daemon, fake Compose driver, fake adapters, fixture recorder | H |

Import direction: `model` is imported by all. `markdown` and `install` import nothing. `runtime`, `canton-client`, `store`, `dar`, and `ui` do not import each other; `ui` imports `markdown`. `services` may import `canton-client`, `store`, and `runtime`. `testkit` may import anything and is imported only by tests.
