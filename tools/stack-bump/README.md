# @sandtable/stack-bump

Creates the stack manifest for a new upstream release, and a report of every upstream file that changed since the previous stack, for a reviewer to read before the new stack is qualified (PLAN.md sections 10.4 and 16, workstream J, milestone M6).

It depends on `@sandtable/model` for the manifest schema, `@sandtable/runtime` for the URL the stack cache fetches files from, `@sandtable/layout-shared` for the files the shared layout reads, and Node built-ins.

## Use

```
node tools/stack-bump/src/main.ts --from <stack-id> --to-tag <tag> [--id <new-stack-id>]
  [--splice <version>] [--canton <version>] [--daml-sdk <version>] [--min-compose <version>]
  [--upstream-path <folder>] [--root <dir>] [--dry-run]
```

| Option | Means |
| --- | --- |
| `--from` | The previous stack, `stacks/<stack-id>.json`. It is only read |
| `--to-tag` | The tag in the previous stack's upstream repository to pin |
| `--id` | The new stack's id. By default the previous id with its Splice version replaced, so `splice-<old>` becomes `splice-<new>` |
| `--splice` | By default the tag, when the previous stack's tag was its Splice version, as Splice's tags are |
| `--canton`, `--daml-sdk`, `--min-compose` | By default the previous stack's. The report marks each one carried over this way, because the tag does not say. Read the pairings from the version compatibility dashboard on docs.canton.network |
| `--upstream-path` | The folder in the repository, when upstream moved it. By default the previous stack's |
| `--root` | The repository. By default the one this tool is in |
| `--dry-run` | Print the report and write nothing |

`GITHUB_TOKEN`, when set, is sent to `api.github.com` only, to raise its rate limit. Each bump makes two API requests.

The report goes to standard output. Unless `--dry-run` is given, it is also written to `stacks/<id>.bump.md`, and the manifest to `stacks/<id>.json`, so the reviewer reads the report in the same change.

Exit codes: 0 when the bump is done, 1 when it failed, 2 for a bad command line. A failure writes nothing.

## What it does

1. Reads and validates the previous manifest.
2. Lists the upstream folder at the previous tag and at the new tag with GitHub's git tree API (`/repos/<repository>/git/trees/<tag>?recursive=1`), which gives each file's mode. This is how the first manifest was pinned (`e2e/spike/pin-upstream.ts`).
3. Fetches every file the new manifest pins from `https://raw.githubusercontent.com/<repository>/<tag>/<path>/<file>`, the URL the stack cache uses, and records its sha256 and whether it is executable.
4. For each file whose content changed, fetches the previous content from the previous tag and checks it against the previous pin, then diffs the two.
5. Validates the new manifest with `StackManifestSchema`, renders the report, and writes the report and then the manifest.

Which files the new manifest pins:

- Every file the previous manifest pins that the new tag still has.
- Every file that is new at the new tag in a top-level folder the previous manifest pins files from (`localnet/`, `sv/`, `validator/`), because the first manifest pinned those folders whole. A file in those folders that the previous tag also had but the previous manifest did not pin stays out, and the report lists it.
- A file the previous manifest pins that is gone is reported as removed. If a new file has exactly its content, it is reported as moved there instead. If a new file has the same name but other content, the report points that out.

What stops a bump, with nothing written:

- Any request that fails, times out, or answers with a status other than 2xx.
- A tree listing that is truncated or not JSON, or a folder with no files at the new tag.
- Previous content that does not match the previous pin: upstream changed under a tag, or the download was altered.
- A previous manifest that pins a file its own tag does not have.
- A new manifest that `StackManifestSchema` refuses.
- `stacks/<id>.json` or `stacks/<id>.bump.md` already exists, or the new id is the previous one. stack-bump never replaces a manifest, and never edits the previous one.

## The report

In this order:

- The versions and upstream folder of both stacks, with the fields carried over marked.
- A summary: how many files are unchanged, changed, added, removed, and moved.
- **Review first**: the changed, added, removed, and moved files that Sandtable's coupling to upstream lives in, each with why it matters. These are the files the shared layout reads or mounts (`UPSTREAM_FILES` in `layouts/shared`), Compose files, whose service names and ports the overlay relies on, env files and `start.sh`, whose exports the rendered environment reproduces, the `app-user` role files the validator unit's configuration is modeled on, and the files the SV unit's ports come from. The rules are in `src/coupling.ts`.
- **Qualification**: the command for each suite under `e2e/`, `npm run qualify -- <suite> --stack <id>`, capabilities first, and the capabilities with no suite yet. stack-bump runs none of them: they need Docker and a real network.
- **Changes**: each file that is not unchanged, with its old and new sha256, mode changes, and a unified diff for text files. A diff longer than 400 lines is cut, with a link to the comparison on GitHub.
- The unchanged files, and what the report does not cover.

The diff is `src/diff.ts`: Myers' algorithm on lines, with three lines of context as `diff -u` prints them.

## A scheduled job

M6's tracking job is not written yet, and this package adds no CI workflow. A scheduled job would call stack-bump like this:

1. Read the Splice releases page and the version compatibility dashboard on docs.canton.network. For each network whose Splice version has no manifest under `stacks/`, take the tag and that network's Canton and Daml SDK versions.
2. Skip a version whose `stacks/<id>.json` exists already, so a job that runs again does nothing.
3. With `GITHUB_TOKEN` set, run `node tools/stack-bump/src/main.ts --from <the stack that network ran> --to-tag <tag> --canton <version> --daml-sdk <version>`, passing `--min-compose` when upstream's stated minimum changed.
4. On exit code 1, report the message from standard error and stop. Nothing was written, so the next run tries again.
5. On exit code 0, run `npm run check`, commit `stacks/<id>.json` and `stacks/<id>.bump.md` on a new branch, and open a pull request whose description is the `.bump.md` file. The checks include a test that every committed manifest pins every file the shared layout reads, so a bump that removed one fails there.
6. The qualification suites run afterwards on the maintainer's machine or a self-hosted runner, one stack at a time, and add `stacks/<id>.qualification.json` to the same pull request. M6's exit is that the pull request is the one reviewed change that makes the release a supported stack.

## Tests

`npm test` runs them without Docker or network access. Every request goes through a fake `fetch` (`src/fake-upstream.ts`) that serves tree listings and raw files for two made-up tags. They cover a bump with no changes, changed text and binary files with their diffs, mode changes, removed, moved, and added files, failed requests of each kind, previous content that does not match its pin, a moved upstream folder, the token reaching only the API, schema validation and the written files, dry runs, refusals, and the diff against a reference algorithm and by applying it.

## Files

| File | Holds |
| --- | --- |
| `src/main.ts` | The command |
| `src/cli.ts` | Parsing the command line |
| `src/run.ts` | One bump: reading the previous manifest, deriving the id and versions, writing the results |
| `src/bump.ts` | Building the new manifest and the fate of every file |
| `src/upstream.ts` | Tree listings, file requests, the injected `fetch` |
| `src/diff.ts` | The line diff |
| `src/coupling.ts` | Which files Sandtable depends on most, and why |
| `src/suites.ts` | Finding the qualification suites |
| `src/report.ts` | The Markdown report |
| `src/fake-upstream.ts` | The fake repository the tests use |

## Not done yet

- The OpenAPI entries for the endpoints Sandtable calls. Stack manifests do not pin the OpenAPI bundle yet (PLAN.md section 10.4), so there is nothing to compare.
- Running the qualification suites and opening the pull request. Both belong to the scheduled job, which needs a runner with Docker.
- The rules for the unit kinds' files are written here by path. If `units/validator` and `units/sv` exported the upstream files they follow, as `layouts/shared` does with `UPSTREAM_FILES`, the report could read them from there.
