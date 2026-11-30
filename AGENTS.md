# Agent and contributor rules

Read [PLAN.md](PLAN.md) first. It is the source of truth for scope, architecture, and workstreams.

## Git

- Never commit, amend, push, tag, or open pull requests. Leave changes in the working tree and ask the maintainer to commit them.
- Do not rewrite history or switch branches unless the maintainer asks.

## Ownership

- Each workstream owns the directories listed for it in PLAN.md section 12. Edit only what your workstream owns, plus its tests.
- `packages/contracts` is shared. Propose changes to it separately and wait for review before building on them.

## Modularity

- Node kinds live in `units/<kind>` and implement `UnitKind`. Features live in `features/<name>` and implement `FeatureModule`.
- No feature imports another feature. No unit kind imports another unit kind.
- Only `packages/canton-client` speaks Canton and Splice wire formats. Everything else uses the domain model from `packages/contracts`.
- No Splice or Canton version strings outside `stacks/`.

## Dependencies

- The complete set of allowed packages is in [dependency-allowlist.json](dependency-allowlist.json).
- Prefer Node built-ins and browser APIs.
- Do not add a package that is small or recent. Write a small module behind an interface.
- Adding to the allowlist needs its own change with a written justification, approved by the maintainer.

## Upstream facts

- Look up Canton and Splice behavior in the pinned protos, OpenAPI specs, and docs.canton.network. Do not rely on memory for API shapes.
- Do not use Splice `*-internal` APIs unless the adapter function is marked unstable and covered by the conformance suite.
- Do not copy code from the Canton Builder Tool repository. It has no license.

## Tests

- Every change has tests that run without Docker, using `fixtures/`.
- Tests that need a live network are tagged and belong to the conformance suite in `e2e/`.

## Style

- TypeScript in strict mode. No `any` at module boundaries.
- Keep unit compose overlays small: the upstream compose file plus one generated overlay.
- Every destructive action in the UI or CLI states what will be lost before it runs.
