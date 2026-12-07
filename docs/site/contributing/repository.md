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

`external/` is git-ignored and holds other repositories worked on next to Sandtable, each a checkout of its own. They are example apps that use Sandtable the way anyone's app does, through their own app specs and the connection contract, and the libraries those apps build from. Nothing in Sandtable reads the folder.

## How the parts fit

- **The model**, `packages/model`, holds the schemas, the domain types, and every interface. Everything depends on it, and changes to it are proposed and reviewed on their own.
- **A unit kind** in `units/<kind>` says what a node needs and the steps that make it join or leave. It never mentions containers or Compose.
- **A layout** in `layouts/<name>` turns what the units need into Compose projects, and says what a change costs.
- **A feature** in `features/<name>` has three entry points. `shared/` holds its routes, types, and CLI commands, with no Node or browser imports. `server/` is the module the daemon loads, and `web/` is the screen the web UI loads. `web/` and `server/` never import each other, and no feature imports another.
- **Only `packages/canton-client`** speaks Canton and Splice wire formats. Everything else uses the model's types, and every call names the user it acts as.

The daemon discovers every `features/<name>/server`, the web UI every `features/<name>/web`, and the CLI and the MCP server every feature's `cliCommands`, so adding a feature needs no change to any of them. Each route says who may call it, which decides what agents may reach. See [Agent access and tokens](../agents/access.md#for-contributors).

## Rules

- **Dependencies.** The complete list of allowed packages is `dependency-allowlist.json`. Prefer Node built-ins and browser APIs, and write a small module instead of adding a small package. `npm run checks` fails on any other package.
- **No build step for Node.** Node 22.18 runs the TypeScript sources directly, so use only syntax it can strip: no enums, namespaces, or parameter properties. Relative imports name the `.ts` file. The npm package is built from the sources for release and finds Sandtable's own files through `packages/install`. Never find one of those files relative to a module's own file. See [Build the package](#build-the-package).
- **Strict TypeScript**, with no `any` at a module's boundary.
- **Tests run without Docker**, using `packages/testkit` and `fixtures/`. Tests that need a live network are qualification suites in `e2e/`, which `npm run a0` runs all together. See [Checking against live nodes](live-checks.md).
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
| `npm test` | Every unit test, with `node:test`, in the folders the script names, so that checkouts in `external/` and agent worktrees in `.claude/` stay out (`tools/checks` fails when a test file is elsewhere), including the docs' tests and the package's end-to-end test, which installs the packed package with npm. `SANDTABLE_SKIP_PACKAGE_TEST=1` skips that test on a machine without npm's cache or the registry |

CI runs `npm ci` and `npm run check` on Node 22.18.

Pushing a `v<version>` tag also runs `.github/workflows/docs.yml`, which builds the docs site and deploys it to GitHub Pages at https://sandtable-hq.github.io/sandtable/, so the site describes the newest release. It can also be run by hand from the Actions tab. It needs two settings in the repository: GitHub Pages takes its source from GitHub Actions, and the `github-pages` environment allows tags matching `v*`, since it allows only the default branch otherwise.

## Build the package

The repository runs from its TypeScript sources, but Node strips types only outside `node_modules`, so the npm package people install holds JavaScript. It is a release artifact built from the repository:

```sh
npm run package
```

writes the package, `@sandtable-hq/sandtable`, into `release/package` and packs it into `release/sandtable-hq-sandtable-<version>.tgz`, the name `npm pack` gives a scoped package. `release/` is git-ignored. With `--out <dir>` the command writes elsewhere, and with `--no-pack` it writes the folder only. The build takes a few seconds.

- **What it holds.** The package holds every runtime module at its own path, compiled to `.js`: the CLI, the daemon, the MCP server, the packages, the unit kinds, the layouts, and each feature's `server/` and `shared/`. The build strips each module's types with Node's own stripper, the one that runs the sources, so lines stay where they were. It also rewrites `./x.ts` imports to `./x.js` and `@sandtable/<name>` imports to relative paths. Next to the modules are the web UI and the docs site, each built by Vite with a `THIRD-PARTY-LICENSES.md` that holds the licenses of the packages it bundles, the docs' Markdown in `docs/site` for the MCP server's documentation tools, `stacks/`, `presets/`, `samples/hello`, and the repository's `LICENSE` and `NOTICE`. The docs site renders `docs/site` as plain files that open from `file://`, and `sandtable docs` opens it. The package's `package.json` takes the repository's version and lists as dependencies only the runtime packages the code imports.
- **What it leaves out.** The package leaves out tests, the testkit, fixtures, the sources of the web UI and the docs site, the repository's own docs outside `docs/site`, the tools, and every feature's `web/`. Because the build follows imports from the entry modules, code that nothing runs is not in it. The build stops and shows the chain of imports when test code or web code would ship.
- **Finding its own files.** The daemon, the CLI, and the MCP server find features, the web UI, stacks, the samples, and each other through `packages/install`, never by a path relative to their own file. `packages/install` tells the package from a checkout by the extension of its own file, `.js` or `.ts`. The build stops if any other module reads `import.meta.dirname`, `filename`, `url`, or `resolve`.
- **Trying it.** Install the tarball somewhere outside the repository and run it:

  ```sh
  cd "$(mktemp -d)" && npm init -y && npm install /path/to/release/sandtable-hq-sandtable-<version>.tgz
  npx sandtable help
  ```

The package's name is kept in one place, `PACKAGE_NAME` in `tools/package/src/manifest.ts`, and the commands keep their names whatever that name is. See `tools/package/README.md`.

## Release a version

A release publishes the package to npm, and creates a GitHub release with the version's notes. [Install](../start/install.md#with-npm) is what users follow. The maintainer releases a version in these steps:

1. Set the version in the root `package.json`, in `package-lock.json`'s two root entries, and in `SANDTABLE_VERSION` in `packages/services/src/context.ts`, which a test keeps equal to the root's. Write the version's notes in `docs/releases/<version>.md`.
2. Run `npm run check`, and the qualification suites on the stack the release ships (`npm run a0`, see [Checking against live nodes](live-checks.md)).
3. Build the package with `npm run package`, and try the tarball outside the repository as a user would, following [Install](../start/install.md#with-npm) from a new shell with no `sandtable` alias.
4. Commit and push, and wait for CI to pass.
5. Publish the tarball you tried, as a member of the `sandtable-hq` npm organization, which owns the scope:

   ```sh
   npm publish ./release/sandtable-hq-sandtable-<version>.tgz --access public
   ```

   npm publishes a scoped package as private unless told otherwise, which the package's `publishConfig` also says. A version can be published only once, so a mistake is fixed by the next version.

6. Tag the commit `v<version>` and push the tag, which deploys the docs site:

   ```sh
   git tag v<version> && git push origin v<version>
   ```

7. Create the GitHub release with the notes, and the tarball for anyone who installs without the registry:

   ```sh
   gh release create v<version> release/sandtable-hq-sandtable-<version>.tgz --repo sandtable-hq/sandtable --title "Sandtable <version>" --notes-file docs/releases/<version>.md
   ```

## Git

Work on a branch, which the maintainer reviews and merges. Commit messages say what changed and why.
