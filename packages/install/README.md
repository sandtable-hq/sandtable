# @sandtable/install

Where Sandtable's own files are (PLAN.md section 18, phase A5). Sandtable runs from one of two trees laid out the same way:

| Tree | Runs | Told by |
| --- | --- | --- |
| A checkout of the repository | The TypeScript sources, which Node strips of their types | This module's own file is `index.ts` |
| The installed npm package | The same runtime modules at the same paths, compiled to JavaScript by `tools/package` | This module's own file is `index.js` |

Everything that finds a file of Sandtable's own, rather than of a project, asks here. Nothing else finds a file relative to its own module: `tools/package` refuses to build a package in which another module reads `import.meta.dirname`, `filename`, `url`, or `resolve`.

| Export | Is |
| --- | --- |
| `install` | The tree this code runs from: `kind` (`checkout` or `package`), `root`, `moduleExtension` (`.ts` or `.js`), and the paths below |
| `install.features` | `features/`, which the daemon, the CLI, and the MCP server discover by folder. `featureEntry(install, name, "server" \| "shared")` is a feature's `index.ts` or `index.js` |
| `install.daemonMain`, `cliMain`, `mcpMain` | The entry modules: the daemon `sandtable start` and `sandtable daemon` start as a child process, and the MCP server the Agents screen's setup starts |
| `install.webDist` | The web UI the daemon serves. In a checkout it exists once `npm run build -w apps/web` has run; the package always holds it |
| `install.docsDist` | The docs site `sandtable docs` opens. In a checkout it exists once `npm run build -w apps/docs` has run; the package always holds it |
| `install.docsPages` | The docs' Markdown and `nav.json`, `docs/site`, which the MCP server's documentation tools read. Both trees hold them |
| `install.stacks`, `presets`, `samples` | The stack manifests, the ready-made specs, and the samples that ship with Sandtable |
| `SAMPLES` | The samples by their folder in `samples/`: `hello` |
| `daemonCommand(root)` | The command that starts the daemon for a project, by the daemon's full path, quoted for the shell. The CLI and the MCP server print it when no daemon runs |
| `versionOf(install)` | The root `package.json`'s version, which the package takes from the repository's |
| `installAt(file)` | The tree a module at `file` belongs to, for tests |

Node built-ins only. It imports nothing of Sandtable's, so anything may import it.

## Tests

`npm test` runs `test/`: the checkout's paths and that every entry is there, the package's paths from a `.js` module, the version, and the daemon command. `tools/package`'s tests run the compiled module from a built package.
