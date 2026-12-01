# tools

Maintenance scripts. Each is an npm workspace.

| Folder | Purpose | Workstream |
| --- | --- | --- |
| `stack-bump/` | Creates a stack manifest for a new Splice release and a review report next to it (`stacks/<id>.bump.md`): every upstream file unchanged, changed (with a diff), added, removed, or moved, with the files Sandtable depends on most flagged. Lists the qualification suites to run; it does not run them, and it does not compare OpenAPI entries yet because manifests do not pin the OpenAPI bundle | J |
| `checks/` | Fails if any `package.json` lists a package missing from `dependency-allowlist.json`, or if an import crosses a module boundary the plan forbids. Also holds the processor that lets ESLint read TypeScript | H |
| `package/` | Builds Sandtable's npm package with `npm run package`: the runtime modules compiled to JavaScript at their own paths, the built web app, stacks, presets, the template, and the hello example, packed with `npm pack` into `release/`. See `package/README.md` | A5 |

Tools use Node built-ins only, apart from `package/`, which uses TypeScript's parser to find import specifiers and the web app's Vite to build it.

## Checks

`npm run check` runs everything CI runs, in this order, and stops at the first failure:

| Script | Runs | Enforces |
| --- | --- | --- |
| `npm run typecheck` | `tsc -p tsconfig.json` | Strict types, and syntax Node can strip |
| `npm run lint` | ESLint, configured in `eslint.config.js` | ESLint's recommended rules, minus those tsc already covers, plus `eqeqeq`, `no-var`, `prefer-const` |
| `npm run format:check` | Prettier, configured in `.prettierrc.json` | Formatting. `npm run format` rewrites files |
| `npm run checks` | `node tools/checks/src/main.ts` | The dependency allowlist and the import boundaries below |
| `npm test` | `node --test "**/*.test.ts"` | Every unit test. Node skips `node_modules` and dot-directories. Qualification suites (`*.qual.ts`) need a network and run only with `npm run qualify`, see `e2e/README.md`. The package's end-to-end test installs the packed tarball with npm, from npm's cache or the registry; `SANDTABLE_SKIP_PACKAGE_TEST=1` skips it, see `package/README.md` |

CI runs `npm ci` and `npm run check` on Node 22.18, the oldest version the repository supports. See `.github/workflows/ci.yml`.

### Repository checks

Run one check with `node tools/checks/src/main.ts allowlist` or `node tools/checks/src/main.ts boundaries`. `--root <dir>` checks another directory. Each violation is printed as `file:line: [rule] message`, followed by the text of each rule broken. The exit code is 1 if any check finds a violation or cannot run.

Both checks read every file in the repository except `node_modules`, directories whose name starts with a dot, and directories that the root `.gitignore` names as `name/`.

**allowlist** reads every `package.json`:

- Every package in `dependencies`, `peerDependencies`, and `optionalDependencies` is a `runtime` package in `dependency-allowlist.json`.
- Every package in `devDependencies` is a `development` package.
- Each one uses a version range from the registry. An alias (`npm:other@1`), git URL, URL, or path would install something else under an allowed name.
- Workspace packages of this repository may depend on each other freely.
- A `package.json` that cannot be parsed, or an allowlist that is missing or malformed, fails the check.

**boundaries** reads every `.ts`, `.tsx`, `.js`, and similar file. It finds static imports, re-exports, side-effect imports, `import()` and `require()` with a literal argument, and `import("...")` types, ignoring comments and strings. Imports of a workspace package by name are resolved to its directory through its `exports`, so the rules apply the same way to `../ledger/shared/index.ts` and to `@sandtable/ledger/shared`.

| Rule | Enforces |
| --- | --- |
| `feature-isolation` | A feature never imports another feature |
| `feature-entry-points` | Inside a feature, `web/` imports only `web/` and `shared/`, `server/` only `server/` and `shared/`, and `shared/` only `shared/` |
| `feature-shared-platform` | A feature's `shared/` imports no Node built-in, no Node-only or browser-only package, and nothing under `apps/`, `packages/ui`, `packages/runtime`, or `packages/store`. Test files (`*.test.*`, `*.spec.*`, `*.qual.*`) are exempt |
| `testkit-only-in-tests` | Only test code imports `packages/testkit`: test files (`*.test.*`, `*.spec.*`, `*.qual.*`), anything under `e2e/`, folders named `test`, `tests`, or `testing` that hold shared test helpers, and the testkit itself. Fakes and fixtures never reach what ships. To develop the web app against fixtures, run the fixture daemon instead of importing it |
| `unit-isolation` | A unit kind never imports another unit kind |
| `unit-no-layout` | A unit kind never imports `layouts/` or `packages/runtime` |
| `unit-no-compose` | Nothing under `units/<kind>/` mentions Docker or Compose in code, strings, file names, or non-Markdown files. The words are matched whole, also inside identifiers: `composeProject` and `DockerHub` are reported, `composedOf` is not. Comments and Markdown are exempt |

### Adding a rule

Rules live in `tools/checks/src/rules.ts`. An import rule receives each import as an `ImportEdge`: the importing file, the specifier, its line, the repository path it resolves to, and whether it is a Node built-in or an external package. It returns a message for a violation and `undefined` otherwise. A content rule says which files it applies to and returns findings with a line for a file's text and tokens.

1. Append the rule to `IMPORT_RULES` or `CONTENT_RULES`, with an id and one sentence that states it.
2. Add a passing case to the clean tree in `boundaries.test.ts` and a test that shows a violation being reported.
3. Add a row to the table above.

### Linting TypeScript without a TypeScript parser

ESLint's own parser reads JavaScript only, and `typescript-eslint` is not in the allowlist. `tools/checks/src/eslint-strip-types.ts` is an ESLint processor that blanks out types with Node's built-in `stripTypeScriptTypes`, the same stripper that runs our code, so lines and columns are unchanged. Consequences:

- Rules that need type information are not available. tsc covers types.
- A fix that would rewrite a range containing types is dropped, because it would delete them. `eslint --fix` still applies the others.
- Syntax Node cannot strip, such as `enum`, is reported as a fatal lint error at line 1. `npm run typecheck` shows where it is.
- `.tsx` files are not linted, because the stripper does not read JSX. The web app will need its own setup.
- `stripTypeScriptTypes` is experimental in Node 22, so the lint and test scripts turn off its experimental warning.

### Formatting

Prettier uses a print width of 160 for code and 100 for JSON, double quotes, and trailing commas. It skips Markdown, which is written by hand, and `e2e/spike/`, which keeps the formatting it was written in. Use `// prettier-ignore` where the layout of a literal carries meaning, for example one array element per source line in a test.

### What is not enforced

These AGENTS.md rules have no automatic check yet:

- No Splice or Canton version strings outside `stacks/`. A content rule could do this, but the spike's tests hold such strings today.
- Only `packages/canton-client` speaks upstream wire formats, and every adapter call takes an explicit actor.
- A feature's `shared/` uses no Node or browser globals such as `process` or `window`. The check covers imports only. A `tsconfig` for `features/*/shared` with `"types": []` would catch globals.
- Directory ownership by workstream, no `*-internal` Splice APIs, no `any` at module boundaries, probe-act-probe steps, and the rules for upstream files and Compose.
