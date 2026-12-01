# Agent and contributor rules

Read [PLAN.md](PLAN.md) first. It is the source of truth for scope, architecture, and workstreams.

## Git

- An agent working in its own worktree may commit to that worktree's branch. Commit messages say what changed and why.
- Never commit to `main`, never merge, and never push, tag, or open pull requests. The maintainer reviews each branch and merges it.
- An agent working in the main checkout does not commit. It leaves changes in the working tree and asks the maintainer to commit them.
- Do not amend or rewrite commits you did not make, and do not switch branches unless the maintainer asks.

## Evidence

- PLAN.md tags claims about upstream as `[V]` (verified) or `[M0]` (not verified yet). Do not build on an `[M0]` statement until `docs/spike-findings.md` resolves it.
- Look up Canton and Splice behavior in the pinned upstream files, protos, OpenAPI specs, and docs.canton.network. Do not rely on memory for API shapes.
- When you verify or disprove something, record how.

## Ownership

- Each workstream owns the directories listed for it in the Workstreams section of PLAN.md. Edit only what your workstream owns, plus its tests.
- `packages/model` is shared. Propose changes to it separately and wait for review before building on them.

## Modularity

- Node kinds live in `units/<kind>` and implement `UnitKind`. A unit kind says what a node needs and never refers to containers or Compose.
- Layouts live in `layouts/<name>` and implement `Layout`. A layout turns what the units need into Compose projects and says what a change costs.
- Features live in `features/<name>` with three entry points: `shared/` (types, no Node or browser imports), `server/` (exports a `ServerModule`), and `web/` (exports a `WebModule`). `web/` and `server/` never import each other.
- No feature imports another feature. Shared behavior goes through the services a feature receives in its context. No unit kind imports another unit kind.
- Only `packages/canton-client` speaks Canton and Splice wire formats. Everything else uses the domain model from `packages/model`. Every adapter call takes an explicit actor.
- No Splice or Canton version strings outside `stacks/`.

## Upstream files

- Never edit upstream files, and never keep modified copies of them. A network is upstream files plus generated configuration and one generated overlay.
- In the shared layout, validate a new configuration before restarting the shared hosts, and keep the last configuration that became ready so a failed change can be rolled back.
- In the isolated layout, units never share a Docker network. Links follow the rule in the Network model section of PLAN.md.
- Never label networks or volumes, never change their definitions for a live unit, and never pass a flag that answers a Compose prompt. Compose recreates what changes, and recreating a volume deletes its data.
- Do not use Splice `*-internal` APIs unless the adapter function is marked unstable and covered by a qualification suite.
- Do not copy code from the Canton Builder Tool repository. It has no license.

## Dependencies

- The complete set of allowed packages is in [dependency-allowlist.json](dependency-allowlist.json).
- Prefer Node built-ins and browser APIs.
- Do not add a package that is small or recent. Write a small module behind an interface.
- Adding to the allowlist needs its own change with a written justification, approved by the maintainer.

## Correctness

- Nothing destructive runs without an approved plan step. This includes cleanup code and tests against a real network.
- Every operation step is probe, act, probe, so it can be repeated after a crash.
- A reader that fails reports unknown. It never reports absent.
- Every disruptive or destructive action in the UI or CLI states what will be interrupted or lost before it runs.

## Tests

- Every change has tests that run without Docker, using `packages/testkit` and `fixtures/`.
- Tests that need a live network belong to a qualification suite in `e2e/`.
- Do not start Docker, pull images, or bring up a network unless your task says so. Networks are large. See the budgets in PLAN.md.

## Documentation

- `docs/site` is the user documentation, one Markdown page per topic with the order in `docs/site/nav.json`. `npm run docs` serves it. See `docs/site/contributing/docs.md`.
- Every change that adds or changes behavior a user can see, such as a command, route, screen, spec field, flag, or tool, updates the matching page in the same change.
- Keep the docs matching the code at all times: a change is not done while a page describes something else.
- The command, route, spec field, and MCP tool references are generated from the code. Refresh them with `npm run docs:generate`. `npm test` fails when they are stale.

## Style

- TypeScript in strict mode. No `any` at module boundaries.
- Node code runs from source without a build step. Use only syntax Node can strip: no enums, namespaces, or parameter properties. Relative imports include the `.ts` extension.
- Keep overlays small. If an overlay grows, ask whether upstream already has a setting for it.
