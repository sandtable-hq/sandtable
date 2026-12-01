# layouts

A layout decides which processes exist and where each unit runs. It takes what the unit kinds in `units/` say they need and renders Compose projects.

| Folder | Processes | Each added validator | Status |
| --- | --- | --- | --- |
| `shared/` | One Canton process for every Canton node, one Splice process for every Splice app, one Postgres. Upstream LocalNet's files unmodified, plus generated configuration mounted into the include slot of upstream's `app-user` role | 0.2 to 0.35 GB | The default. An SV and ten validators measured 6.9 GB |
| `isolated/` | Every unit is its own Compose project from upstream's SV and validator bundles, linked through uplinks | 2.1 to 2.4 GB | Proven by the spike. Built after the first release, as an option for a node to stop, limit, or crash alone |

Each folder exports one `Layout` implementation: `render`, `classify`, `hostsOf`, `apply`, `release`. `shared/` is `@sandtable/layout-shared`, and its README describes what it renders and the steps it runs.

Rules:

- `render` is pure. It returns projects with their upstream files, env files, the variables Compose is run with, profiles, generated files, and ports.
- Upstream files are used unmodified from the read-only stack cache.
- `classify` says what a change to the network costs in this layout: which hosts restart, and whether the change is safe, disruptive, or destructive. In the shared layout, any change to the set of nodes restarts the shared hosts.
- The shared layout validates a new configuration before a restart and keeps the last configuration that became ready, so a failed change is rolled back.
- Generated node configuration goes into a directory named after a hash of its content, and that path is what gets mounted. Compose only notices a changed mount path, so this is what makes a change restart the hosts and an unchanged network restart nothing.
- New databases are created inside the running Postgres. Postgres is not restarted when nodes come and go.
- Onboarding secrets reach containers as variables in the owner-only overlay, never in a mounted file.
- Networks and volumes are never labeled and their definitions never change for a live network. Compose recreates what changes, and recreating a volume deletes its data.
- Every service gets `restart: "no"`. Crashed containers are restarted by Sandtable.
- In the isolated layout, units never share a Docker network. The linking rule is in the Network model section of PLAN.md.

Owned by workstream A.
