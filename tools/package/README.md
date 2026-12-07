# @sandtable/package

Builds Sandtable's npm package, so that `sandtable` runs without a checkout (PLAN.md section 18, phase A5). Node runs TypeScript only outside `node_modules`, so the package holds JavaScript. The repository keeps running from its TypeScript sources with no build step (decision 7): the package is a release artifact built from them.

```sh
npm run package                  # writes release/package and packs release/sandtable-hq-sandtable-<version>.tgz
npm run package -- --out <dir>   # somewhere else
npm run package -- --no-pack     # the folder only
```

`release/` is git-ignored. A release publishes the tarball to npm and attaches it to a GitHub release (`docs/site/contributing/repository.md`, "Release a version"). To try the package first, install the tarball somewhere else: `npm install <path to the tarball>`, then `npx sandtable help`.

## What it builds

The package is the repository's runtime tree compiled in place (`src/modules.ts`):

- Every runtime module at its own path, as `.js`: the CLI, the daemon, the MCP server, the packages, the unit kinds, the layouts, and each feature's `server/` and `shared/`. The walk starts from the commands' entries, the daemon that `start` starts, `packages/install`, and each feature's entries, and follows every import the compiled code keeps, so the package holds what runs and nothing else.
- A module is compiled the way Node runs it in a checkout: Node's own type stripper replaces its types with whitespace, so lines and columns stay where they were. Then its imports are rewritten: `./x.ts` to `./x.js`, and `@sandtable/<name>` to the relative path of the file that workspace exports. The package holds no workspace `package.json` and no `node_modules`; its only bare imports are Node built-ins and the allowlist's runtime packages.
- Because the tree keeps its layout, the daemon, the CLI, and the MCP server still discover features by folder, and `packages/install` finds everything else by the same relative paths: it tells the package from a checkout by its own file's extension.
- The web app, built by Vite into `apps/web/dist`, and the docs site, built by Vite into `apps/docs/dist` from `docs/site`, both without source maps. Each holds a `THIRD-PARTY-LICENSES.md` with the licenses of the packages Vite bundled into it, since minifying drops their headers. `sandtable docs` opens the docs site from the package.
- The repository's `LICENSE` (Apache 2.0) and `NOTICE`, which Apache 2.0 asks anyone who redistributes Sandtable to keep.
- `docs/site`, the docs' Markdown and `nav.json`, which the MCP server's `docs_search` and `docs_read` read.
- The JSON files of `stacks/` and its subfolders, which hold the stack manifests and the public networks' snapshots (`stacks/networks/`, which the Traffic screen prices with), `presets/*.json`, and the samples (`samples/hello`), without files whose names start with a dot.
- A `package.json` (`src/manifest.ts`): the name, `@sandtable-hq/sandtable`, kept in `PACKAGE_NAME` and nowhere else (scoped because `sandtable` on npm is another project, and public by its `publishConfig`), the license, the documentation site as its homepage (`DOCS_URL`), the repository and issue links, the repository's version and `engines`, the commands `sandtable` and `sandtable-mcp`, and as dependencies only the runtime packages the compiled code imports, at the range the workspaces give them: today zod, `@grpc/grpc-js`, and `@grpc/proto-loader`.

The build stops, saying why, when a module would bring test code (test files, `test/`, `testing/`, the testkit, fixtures), a web module, or a package outside the allowlist's runtime section; when a module other than `packages/install` finds files relative to itself with `import.meta`, which would find nothing once installed; or when the finished folder holds TypeScript, test code, or an import that does not resolve inside it (`src/verify.ts`). It writes into a new folder next to `release/package`, which takes its place once it is checked, so a failed build leaves the previous one as it was.

## Tests

`npm test` runs:

- `src/modules.test.ts`: compiling and rewriting on small trees, and every reason the build stops.
- `src/build.test.ts`: the package built from this repository into a temporary folder, with stand-ins for the web app and the docs site: what it holds and leaves out, its `package.json`, the tarball's file list, every import resolving, and the compiled CLI running `help`, `check` on a copy of the hello sample it holds, and `docs --print`, and the compiled install module and MCP setup naming the package's files, all with Node's type stripping turned off.
- `src/installed.test.ts`, end to end: builds and packs the package with the real web app and docs site, installs the tarball into a temporary folder with `npm install --prefer-offline`, and runs the installed `sandtable help` (also through `npm exec`), `sandtable check` on a copy of the hello sample it holds, `sandtable docs --print`, and `sandtable-mcp` through an MCP initialize, tools/list, `docs_read`, and `docs_search` over stdio, with type stripping off. A few seconds with npm's cache warm; it needs the cache or the registry. `SANDTABLE_SKIP_PACKAGE_TEST=1` skips it.

Owned by the A5 packaging work. Uses Node built-ins, TypeScript's parser to find import specifiers, and Vite through the web app's own build.
