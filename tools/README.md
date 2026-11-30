# tools

Maintenance scripts. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `stack-bump/` | Creates a StackManifest for a new Splice release, diffs the upstream compose files and the OpenAPI entries we call against the previous stack, and runs the conformance suite | J |
| `check-dependencies/` | Fails if any `package.json` lists a package missing from `dependency-allowlist.json` | H |

Tools use Node built-ins only.
