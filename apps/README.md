# apps

Runnable programs. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `daemon/` | Local control plane: HTTP server on 127.0.0.1, reconciler, module registry | D |
| `cli/` | Thin command-line client over the control API | D |
| `web/` | UI shell that mounts the panels from `features/` | F |
| `desktop/` | Electron shell that runs the daemon in its main process and opens the web UI | I |

Apps wire things together. Logic belongs in `packages/`, `units/`, or `features/`.
