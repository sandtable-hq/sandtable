# apps

Runnable programs. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `daemon/` | Local control plane: HTTP server on 127.0.0.1 and module registry. Loads the `server/` entry point of each feature | D |
| `cli/` | Thin command-line client over the control API | D |
| `web/` | UI shell. Loads the `web/` entry point of each feature | F |
| `desktop/` | Electron shell that runs the daemon in a utility process and opens the web UI | I |

Apps wire things together. Logic belongs in `packages/`, `units/`, or `features/`.
