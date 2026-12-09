# @sandtable/runtime

Runs `docker compose` for one project at a time and reads what Docker has: the merged config, container state, memory, logs, and image digests. It also runs pre-flight checks, finds Sandtable's Compose projects by label for `sandtable gc`, and keeps the verified caches of upstream files and Admin API protos a stack pins. It implements `RuntimeDriver` from `@sandtable/model` (PLAN.md sections 3, 6.3, 7.8, 10.4).

It depends only on `@sandtable/model` and Node built-ins. It shells out to the `docker` CLI.

## Use

```ts
import { createComposeDriver, ensureStackFiles } from "@sandtable/runtime";

const driver = createComposeDriver();
const check = await driver.preflight({ neededMiB: 5100, ports, minCompose: stack.minCompose });
if (!check.ok) report(check.problems);

const { dir } = await ensureStackFiles(stack, ".sandtable/cache/upstream");
await driver.up(project, { signal });
const containers = await driver.snapshot(project.project);
```

`project` is a `ComposeProject`, which a layout renders. Every path in it is absolute.

## What it runs

Every Compose call starts with the same arguments in the same order:

```
docker compose -p <project> --project-directory <dir> -f <file>... --env-file <file>... --profile <p>... <command>
```

| Method | Command |
| --- | --- |
| `mergedConfig`, `inspectConfig` | `config --format json`, with `profiles`. `inspectConfig` also returns Compose's warnings, such as a variable that is not set |
| `up` | `up -d [service...]`, with `profiles` |
| `stop` | `stop`, with `allProfiles`, so services started under any profile stop too |
| `down` | `down`, plus `--volumes` only when asked, with `allProfiles` |
| `snapshot` | `docker ps -a --filter label=com.docker.compose.project=<project>`, then `docker inspect --type container` with a template that reads id, name, state, exit code, start time, health, and labels |
| `stats` | The project's running containers, then `docker stats --no-stream --format '{{json .}}'`. A container Docker could not measure (`--`) is listed with `memoryMiB` and `limitMiB` null |
| `exec` | `docker exec [-i] [--user u] <container> <argv>` |
| `logs` | `docker logs --timestamps [--since s] [--tail n] <container>`, stdout and stderr merged back into one list by timestamp |
| `imageDigests` | `docker image inspect` per image. The repo digest for the image's repository, `null` when the image is not present |
| `listProjects` | Containers, networks, and volumes that carry `com.docker.compose.project`, grouped by project, for names that start with a prefix (`st-` by default). Part of the model's `RuntimeDriver`, which the daemon's ownership check uses |
| `volumeSizes` | `docker system df -v --format '{{json .Volumes}}'`: each volume's size in bytes. A volume Docker cannot size is left out, never zero |
| `removeDiscovered` | What `listProjects` found of one project, without its Compose files: `docker rm --force --volumes <ids>`, then `docker volume rm`, then `docker network rm`. Only for `sandtable destroy --orphaned`, after the person approved what it lists |
| `preflight` | `docker info`, `docker compose version --short`, `docker stats --no-stream`, and a bind on `127.0.0.1:<port>` for each port |

The rules it keeps:

- **A minimal environment.** The process environment overrides Compose's env files, so a variable left in the developer's shell would change the network. Commands get `PATH`, `HOME`, `TMPDIR`, and the `DOCKER_*` connection variables from this process, plus `ComposeProject.env` for Compose calls, and nothing else. `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE`, and the like are never passed from the shell, and a project may not set them either: `ComposeProject.env` is refused if it names a `COMPOSE_*` variable, which Compose reads as a setting (`COMPOSE_REMOVE_ORPHANS` would act like `--remove-orphans`), or one of the variables above.
- **Stopping stops everything it started.** Each command runs in its own process group, and a timeout or abort signals the whole group, so the Compose plugin that `docker compose` starts is stopped with it.
- **No flag that answers a prompt.** The driver never builds `-y`, `--yes`, `--remove-orphans`, `--rmi`, or `--force-recreate`, refuses to run a Compose command that contains one, and gives Compose an empty standard input, so a question Compose asks, such as whether to recreate a volume whose definition changed, never gets a yes. What Compose 5.3.1 does then is not verified here; the layout compares definitions before `up` so that the question does not come up (see Frozen definitions).
- **No labels on networks or volumes.** The driver creates nothing with `docker network` or `docker volume`. Labels go on services, in the layout's overlay.
- **Containers by label, never by name.** A Compose client killed while recreating a container can leave the old one under `<id>_<name>` (spike, F15). `snapshot` and `listProjects` find it by its project label.
- **Arguments that cannot be read as flags.** Project names, profiles, services, container names, and image references are checked before anything runs, and every path must be absolute.
- **A timeout and an AbortSignal on every call.** Defaults are in `DEFAULT_TIMEOUTS`: 30 seconds for reads, 30 minutes for `up`, which may pull images. On timeout or abort the command gets SIGTERM, then SIGKILL after five seconds.
- **Failures are errors, not empty results.** A command that exits non-zero, cannot start, times out, or prints output the parser does not recognize throws a `DockerError` with the command, the exit code, and stderr. A caller reports unknown. Two failures are read as absence because Docker says so: `No such image` makes a digest `null`, and `No such container` during `inspect` drops a container removed after it was listed. `exec` returns the command's own exit code, and throws only when Docker itself failed.

## Pre-flight

`preflight({ neededMiB, ports, minCompose, excludeProjects? })` returns the model's `PreflightResult`. It checks that Docker answers, that `docker compose version` is at least `minCompose` compared part by part as numbers, that the memory Docker has minus what running containers use covers `neededMiB`, and that every port is free on 127.0.0.1. Running containers of the projects in `excludeProjects` count as free memory, for a change that restarts a network's own hosts. Problems are sentences for the UI, for example:

> This network needs about 5100 MiB of memory. Docker has 7837 MiB, and running containers already use 6830 MiB, which leaves 1007 MiB. Stop other containers, or give Docker more memory in Docker Desktop's settings.

`docker info --format '{{json .}}'` exits 0 even when the daemon cannot be reached, and puts the error in `ServerErrors`. Pre-flight reads it there.

## Frozen definitions

`frozenDefinitionChanges(applied, next)` compares the `networks` and `volumes` sections of two merged configs and lists what was added, removed, or changed. Compose recreates a network or volume whose definition changed, and recreating a volume deletes its data, so a layout calls this before every `up` and treats any change as a destructive step (PLAN.md section 6.3).

## Stack cache

`ensureStackFiles(manifest, cacheRoot, { fetch })` makes `<cacheRoot>/<stack id>/` hold every file in the manifest's `upstreamFiles`:

- A file present with the right sha256 is kept, and made read-only if it was not.
- A missing file is fetched from `https://raw.githubusercontent.com/<repository>/<tag>/<path>/<file>`, checked against its sha256 before anything is written, written to a temporary file, set to mode 0444 or 0555 for executables, and renamed into place.
- A file present with the wrong content is replaced the same way, and listed in `replaced`.
- A download that does not match the manifest, or an HTTP error, throws and writes nothing.

`checkStackFiles(manifest, cacheRoot)` reports each file as `ok`, `writable`, `mismatch`, or `missing` without changing anything. The cache the spike filled on the reference machine passes it: all 72 files match, and all are still writable because the spike did not make them read-only.

## Proto cache

The Admin API's `.proto` files ship inside the `canton` image (spike, F19), not in the upstream repository. A stack manifest pins them under `protos`: the image, the folder inside it, and a sha256 per file. `ensureProtoFiles(manifest, cacheRoot, { run })` makes `<cacheRoot>/<stack id>/` hold every pinned file, and returns that folder for the gRPC client in `packages/canton-client`. Sandtable's cache root is `.sandtable/cache/protos`.

- It checks the cache first. A cache that matches costs no Docker call, and a writable file is made read-only.
- Otherwise it copies the folder out of the local image: `docker image inspect` (the image must be here; it is never pulled for this, and `docker create` gets `--pull never`), `docker create` of a stopped temporary container named `st-protos-<random>` with no network and the label `sandtable.purpose=protos`, `docker cp <container>:<path>/. <staging folder>`, and `docker rm <container>`. The container is never started, and the removal runs even when the copy fails or is cancelled. Nothing else is created or removed.
- Every file it needs is checked against its sha256 in the staging folder before anything is written. A file that is missing from the image or differs from the manifest throws and writes nothing. Verified files are written atomically, mode 0444, and only pinned files are kept.
- It checks the cache again before returning.
- If the copy worked but the container could not be removed, the files are used and `leftoverContainer` names the container. A crash between create and rm leaves one stopped container with that label and no data, which `docker rm` removes.

`checkProtoFiles(manifest, dir)` reports each pinned file as `ok`, `writable`, `mismatch`, or `missing` without changing anything. A test checks the committed fixtures in `fixtures/<stack>/protos/` with it, and `SANDTABLE_PROTO_CACHE=<folder> [SANDTABLE_PROTO_STACK=<id>] npm test` checks a real copy. The copy the spike made on the reference machine matches all 152 pinned files.

## Tests

```
npm test                                                   unit tests, no Docker
node --test e2e/runtime/driver.qual.ts                     qualification suite, needs Docker
npm run record-testdata -w @sandtable/runtime -- --project <name>   records real docker output
SANDTABLE_UPSTREAM_CACHE=<cache root> npm test                    also checks a real upstream cache
```

The unit tests run the driver against `fakeRunner`, which records every argv and environment and answers with docker output from `src/testdata/`; see its README for which files are recorded and which are written by hand. The runner itself is tested with real child processes. The stack cache is tested in a temporary directory with a fake fetch, and the proto cache with the fake runner, whose `docker cp` writes files into the staging folder; no container is created by the tests.

The qualification suite brings up one throwaway project with a busybox service, checks every method against it, and removes only that project.

## Files

| File | Holds |
| --- | --- |
| `src/compose.ts` | `createComposeDriver` and `ComposeDriver` |
| `src/cli.ts` | Building docker and Compose command lines, argument checks, timeouts |
| `src/run.ts` | `Runner`, the process runner, `DockerError`, `minimalEnv` |
| `src/parse.ts` | Parsers for docker output and the templates the driver passes |
| `src/preflight.ts` | Pre-flight checks and the loopback port probe |
| `src/discovery.ts` | `listProjects` |
| `src/frozen.ts` | `frozenDefinitionChanges` |
| `src/stack-cache.ts` | `ensureStackFiles`, `checkStackFiles` |
| `src/protos.ts` | `ensureProtoFiles`, `checkProtoFiles`: the Admin API protos, copied out of the local image |
| `src/fake-runner.ts` | The runner the tests use |
| `scripts/record-testdata.ts` | Records real docker output into `src/testdata/recorded/` |

## Not done yet

- Free disk in pre-flight. `PreflightResult` has no field for it, and Docker Desktop's disk is inside its VM.
- Finding `docker` when the PATH does not have it, which a desktop app needs (PLAN.md section 20, M6). `docker` can be given as an option.
- Most testdata is written by hand because Docker did not run on the day this was written. `scripts/record-testdata.ts` and `recorded.test.ts` are there to replace it.
