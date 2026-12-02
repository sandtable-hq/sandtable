# Repository and rules

This page is for people who change Sandtable. `PLAN.md` at the repository's root is the source of truth for scope and architecture, and `AGENTS.md` holds the rules every contributor and coding agent follows. This page summarizes both.

## Layout

| Directory | Holds |
| --- | --- |
| `apps/` | Runnable programs: the daemon, the CLI, the web UI, the MCP server for agents, and this documentation site |
| `packages/` | Shared libraries: the model, the runtime driver, the Canton and Splice adapters, the services, the store, the DAR reader, the Markdown parser, the UI kit, the Sandtable home, where Sandtable's own files are (`install`), and the testkit |
| `units/` | One folder per node kind: what a node needs, never how it runs |
| `layouts/` | How nodes map to processes. `shared` is the default |
| `features/` | One folder per feature, each with `shared/`, `server/`, and `web/` entry points |
| `stacks/` | One manifest per supported Splice and Canton version |
| `presets/` | Ready-made specs |
| `samples/` | Ready-made projects to try Sandtable with, such as `samples/hello`, and their tests |
| `fixtures/` | Recorded upstream files and API responses, used by tests |
| `e2e/` | Qualification suites that run against a real network |
| `tools/` | Repository checks, the stack upgrade tool, and the tool that builds the npm package |
| `docs/` | The spike's findings, and `docs/site`, these pages |

Each directory has a README that says what belongs in it.

`external/` is git-ignored. It holds other repositories worked on next to Sandtable, each a checkout of its own: example apps that use Sandtable the way anyone's app does, through their own app specs and the connection contract, and the libraries they build from. Nothing in Sandtable reads it.

## How the parts fit

- **The model**, `packages/model`, holds the schemas, the domain types, and every interface. Everything depends on it, and changes to it are proposed and reviewed on their own.
- **A unit kind** in `units/<kind>` says what a node needs and the steps that make it join or leave. It never mentions containers or Compose.
- **A layout** in `layouts/<name>` turns what the units need into Compose projects, and says what a change costs.
- **A feature** in `features/<name>` has three entry points: `shared/` with its routes, types, and CLI commands, and no Node or browser imports; `server/`, the module the daemon loads; and `web/`, the screen the web UI loads. `web/` and `server/` never import each other, and no feature imports another.
- **Only `packages/canton-client`** speaks Canton and Splice wire formats. Everything else uses the model's types, and every call names the user it acts as.

The daemon discovers every `features/<name>/server`, the web UI every `features/<name>/web`, and the CLI and the MCP server every feature's `cliCommands`. Adding a feature needs no change to any of them. Each route says who may call it, which decides what agents may reach: see [Agent access and tokens](../agents/access.md#for-contributors).

## Rules

- **Dependencies.** The complete list of allowed packages is `dependency-allowlist.json`. Prefer Node built-ins and browser APIs, and write a small module instead of adding a small package. `npm run checks` fails on any other package.
- **No build step for Node.** Node 22.18 runs the TypeScript sources directly, so use only syntax it can strip: no enums, namespaces, or parameter properties. Relative imports name the `.ts` file. The npm package is built from the sources for release, and finds Sandtable's own files through `packages/install`: never find one relative to a module's own file. See [Build the package](#build-the-package).
- **Strict TypeScript**, with no `any` at a module's boundary.
- **Tests run without Docker**, using `packages/testkit` and `fixtures/`. Tests that need a live network are qualification suites in `e2e/`, which `npm run a0` runs all together: see [Checking against live nodes](live-checks.md).
- **Nothing destructive without an approved plan step**, cleanup code and tests included. Every step is probe, act, probe, so it can be repeated after a crash.
- **A reader that fails reports unknown**, never absent.
- **Every disruptive or destructive action says what it interrupts or loses** before it runs, in the UI and the CLI.
- **Upstream files are never edited.** A network is upstream's files, generated configuration, and one generated overlay.
- **No Splice or Canton version strings outside `stacks/`**, apart from the stack id a spec names.
- **Documentation changes with behavior.** See [Keeping the docs current](docs.md).

## Checks

```sh
npm run check
```

runs, in order, and stops at the first failure:

| Script | Checks |
| --- | --- |
| `npm run typecheck` | Strict types, for the Node code, the web UI, and this site |
| `npm run lint` | ESLint |
| `npm run format:check` | Prettier. `npm run format` rewrites files |
| `npm run checks` | The dependency allowlist and the import boundaries between features, units, and layouts |
| `npm test` | Every unit test, with `node:test`. The docs' tests are among them, and the package's end-to-end test, which installs the packed package with npm: `SANDTABLE_SKIP_PACKAGE_TEST=1` skips it on a machine without npm's cache or the registry |

CI runs `npm ci` and `npm run check` on Node 22.18.

## Build the package

The repository runs from its TypeScript sources, but Node strips types only outside `node_modules`, so the npm package people install holds JavaScript. It is a release artifact built from the repository:

```sh
npm run package
```

writes the package, `@ericnordelo/sandtable`, into `release/package` and packs it into `release/ericnordelo-sandtable-<version>.tgz`, the name `npm pack` gives a scoped package. `release/` is git-ignored. `--out <dir>` writes elsewhere, and `--no-pack` writes the folder only. It takes a few seconds.

- **What it holds.** Every runtime module at its own path, compiled to `.js`: the CLI, the daemon, the MCP server, the packages, the unit kinds, the layouts, and each feature's `server/` and `shared/`. It strips each module's types with Node's own stripper, the one that runs the sources, so lines stay where they were, and rewrites `./x.ts` imports to `./x.js` and `@sandtable/<name>` imports to relative paths. Next to them: the web UI built by Vite, `stacks/`, `presets/`, and `samples/hello`. Its `package.json` takes the repository's version and lists as dependencies only the runtime packages the code imports.
- **What it leaves out.** Tests, the testkit, fixtures, the web UI's sources, the docs, the tools, and every feature's `web/`. The build follows imports from the entry modules, so code nothing runs is not in it, and it stops with the chain of imports when test code or web code would ship.
- **Finding its own files.** The daemon, the CLI, and the MCP server find features, the web UI, stacks, the samples, and each other through `packages/install`, never by a path relative to their own file. It tells the package from a checkout by its own file's extension, `.js` or `.ts`. The build stops if any other module reads `import.meta.dirname`, `filename`, `url`, or `resolve`.
- **Trying it.** Install the tarball somewhere outside the repository and run it:

  ```sh
  cd "$(mktemp -d)" && npm init -y && npm install /path/to/release/ericnordelo-sandtable-0.0.0.tgz
  npx sandtable help
  ```

Publishing is the maintainer's: `npm publish release/ericnordelo-sandtable-<version>.tgz`. Its `package.json` says `"publishConfig": { "access": "public" }`, since npm publishes a scoped package as private otherwise. The package's name is kept in one place, `PACKAGE_NAME` in `tools/package/src/manifest.ts`. The commands keep their names whatever it is. See `tools/package/README.md`.

## Git

Work on a branch. The maintainer reviews each branch and merges it. Commit messages say what changed and why.
