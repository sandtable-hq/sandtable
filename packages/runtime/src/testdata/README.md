# testdata

Output of the docker CLI, used by the unit tests in place of a running Docker. Files end in `.out` for stdout and `.err` for stderr, so Prettier leaves them byte for byte as Docker printed them.

## recorded/

Real output from the reference machine. Home directory paths are replaced with `/Users/dev`, and stack version strings with `<stack-version>`.

| File | Command | Recorded |
| --- | --- | --- |
| `docker-compose-version-short.out` | `docker compose version --short` | Compose 5.3.1 |
| `docker-info.daemon-down.out`, `.err` | `docker info --format '{{json .}}'` | Docker Desktop not running. The command exits 0 and reports the failure in `ServerErrors` |
| `docker-ps.daemon-down.err` | `docker ps -a --filter label=... --format '{{json .}}'` | Docker Desktop not running, exit 1. The request URL ends in `size=1`: `{{json .}}` makes the CLI ask for container sizes, which is why the driver uses a narrower template |
| `docker-image-inspect.daemon-down.err` | `docker image inspect --format ... busybox` | Docker Desktop not running, exit 1, after more than two minutes |

On 2026-11-30 Docker Desktop on the reference machine did not start, so only these could be recorded. With Docker running, `npm run record-testdata -w @sandtable/runtime -- --project <a running project>` records the rest with read-only commands, and `recorded.test.ts` checks the parsers against whatever is there. It records logs only for a container named with `--logs`, because a node's log can hold secrets; read them before committing.

## The other files

Written by hand in the formats the docker CLI prints for the templates the driver uses (`PS_FORMAT`, `CONTAINER_INSPECT_FORMAT`, and `IMAGE_INSPECT_FORMAT` in `../parse.ts`, and `{{json .}}` for stats, info, and network and volume listings). They describe a network like the spike's `wb-e12`, named `st-e12` here as Sandtable names its networks, including a container left under the temporary name `<id>_st-e12-canton` by a Compose client killed while recreating it (spike, F15), and a container `docker stats` could not measure (`--`). Image tags are `pinned`, not real versions. When recordings from a running Docker exist, compare them with these and correct any field that differs.
