# tools

Maintenance scripts. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `stack-bump/` | Creates a stack manifest for a new Splice release. Diffs every upstream file the unit kinds depend on, including `start.sh` and `.env`, and the OpenAPI entries for the endpoints we call, against the previous stack. Then runs the qualification suites | J |
| `checks/` | Fails if any `package.json` lists a package missing from `dependency-allowlist.json`, if a feature's `web/` and `server/` import each other, or if a feature imports another feature | H |

Tools use Node built-ins only.
