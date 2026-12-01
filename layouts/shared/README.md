# @sandtable/layout-shared

The default layout. Every Canton node runs in one process, every Splice app in another, and one Postgres holds every database. It is upstream LocalNet at the pinned tag, used unmodified, plus generated configuration for the validators (PLAN.md section 6.2). It implements `Layout` from `@sandtable/model`.

The spike ran this layout with an SV and ten validators in 6.9 GB (findings F13 and F14). This package turns the spike's renderer (`e2e/spike/lib/shared.ts`) and driver (`e2e/spike/e12-shared.ts`) into the model's interfaces.

## What it renders

`render(input)` is pure. For the units it is given, each with its contribution, it returns one Compose project, the generated files, the published ports, the databases, a configuration hash, and every problem it finds.

```
<networkDir>/
  overlay.yaml                    container names, restart policy, ports, mounts, heaps, secrets. Owner-only
  config/<hash>/canton/app.conf   one block per unit that brings Canton configuration
  config/<hash>/canton/app-auth.conf
  config/<hash>/splice/app.conf   one block per unit that brings Splice configuration
  config/<hash>/splice/app-auth.conf
  config/<hash>/layout.json       this layout's record of the configuration. No secrets
  effective.json                  written by the restart step: the merged configuration. Owner-only
  applied.json                    written by the restart step: which configuration the hosts run. Owner-only
```

The project:

| Field | Value |
| --- | --- |
| Name | `st-<network>`. Container names are `st-<network>-<service>` |
| Files | Upstream's `localnet/compose.yaml` and `localnet/resource-constraints.yaml`, then `overlay.yaml` |
| Env files | Upstream's `localnet/compose.env` and `localnet/env/common.env` |
| Profiles | `sv` only, for `up` and for `stop` and `down` |
| Variables | `LOCALNET_DIR`, `IMAGE_TAG` from the stack, `DOCKER_NETWORK`, `SV_PROFILE=on`, `APP_PROVIDER_PROFILE=off`, `APP_USER_PROFILE=off`, and the two upstream's file requires: `PARTY_HINT` (read only by the roles that are off) and `ALPHA_PROTOCOL_VERSION_ENV` (pointed at a file that does not exist, which keeps it off) |

The overlay, for every service upstream runs with the `sv` profile (`postgres`, `canton`, `splice`, `nginx`, and the three web UIs):

- `container_name: st-<network>-<service>` and `restart: "no"`. Sandtable restarts what crashes, and nothing starts by itself when Docker starts (PLAN.md section 7.8).
- Labels `sandtable.network`, `sandtable.layout`, `sandtable.dir`, and on `canton` and `splice` `sandtable.config` with the hash. Labels go on services only, never on networks or volumes.
- `ports: !override [...]` replaces upstream's lists with the units' bindings, all on 127.0.0.1. Postgres publishes nothing.
- `canton` and `splice` mount `config/<hash>/canton` and `config/<hash>/splice` read-only at `/app/app-user/on`, the include slot of upstream's `app-user` role, which is empty when that role is off. They get `mem_limit` and `_JAVA_OPTIONS` with a fixed heap sized from the number of nodes, one `ADDITIONAL_CONFIG_SANDTABLE_<UNIT>` variable per unit with extra configuration, and each unit variable whose name their configuration refers to.

Which service serves an endpoint follows its name: the Ledger, Admin, and JSON APIs and the SV's sequencer and mediator APIs are in `canton`, the validator, SV, and Scan APIs in `splice`, the SV's web UIs in `nginx`.

### The configuration hash

`configHash` covers the node configuration files, the extra configuration, the names of the units' variables, the ports, the heaps and limits, and the databases. It leaves out the values of the units' variables, which are onboarding secrets and never change once issued. It names the directory the overlay mounts. Compose cannot see a change inside a mounted file, but it sees a changed mount path, so the shared processes are recreated exactly when the configuration changes and never otherwise (spike, F14). Old directories are kept: the one that last became ready is what a rollback mounts.

### Memory

| Process | Heap | Limit |
| --- | --- | --- |
| `canton` | 640 + 150 per participant MiB, between 1024 and 4096 | Heap + 1536 |
| `splice` | 640 + 32 per Splice app MiB, between 768 and 2048 | Heap + 1536 |
| `postgres` | Upstream's 2 GB, unchanged: changing it later would restart Postgres | |

With ten validators this gives the heaps the spike ran with: 2290 MiB and 1056 MiB. `estimateMiB(units)` sums what the units say they cost: 4200 MiB for the SV and the shared processes plus 300 per validator (PLAN.md section 3).

### Problems

`render` reports, before anything is written:

- Host ports outside 1024 to 49151 or used twice, ports used twice inside one process, and ports upstream's nodes already listen on.
- Endpoints no shared process serves.
- Node names defined by two units or by upstream's own files, party hints not of the form `<organization>-<function>-<number>` or shared by two validators. One bad party hint stops the whole Splice process (spike, F13).
- Databases named twice, named like upstream's, or not lowercase letters, digits, and hyphens.
- A unit variable no configuration refers to, and a `SANDTABLE_` variable a configuration refers to that no unit sets.
- No sv unit or two, a unit included twice, more database connections than Postgres accepts, relative paths, and upstream files the stack does not pin.

## Applying a configuration

`apply()` returns the steps that bring the hosts to `ctx.rendered`. Each is probe, act, probe.

| Step | Class | Probe | Act |
| --- | --- | --- | --- |
| `shared:write-config` | safe | Every generated file exists with its content and mode | Refuses a rendering with problems. Writes each file atomically: 0600 for the overlay, 0644 for node configuration, which containers running as another user read |
| `shared:check-config` | safe | The merged configuration breaks no rule | Fails with every broken rule |
| `shared:start-postgres` | safe | Postgres runs and is healthy | `up` for Postgres alone. Its definition never depends on the units, so this never restarts it |
| `shared:create-databases` | safe | Every rendered database exists | `CREATE DATABASE` with psql inside the running Postgres |
| `shared:restart-hosts` | disruptive | `applied.json` names this rendering and every host runs | `up`, which recreates exactly what changed. Writes `effective.json` and `applied.json` |
| `shared:wait-ready` | safe | The `applied.json` marker names this configuration and its overlay, every host is running and healthy, and every unit's validator app is ready | Polls. Fails at once when a host has exited. Leaves `state.ready` to the operation engine, which records it after the last apply step |

The rules on the merged configuration (`checkMerged`, PLAN.md section 6.3): the project name; exactly the `sv` role's services; container names scoped to the network; `restart: "no"` everywhere; exactly the rendered ports, all on 127.0.0.1; the generated configuration in the include slot, read-only; both validator roles off; Postgres accepting the connections the units need; networks and volumes scoped to the network, not external, and without Sandtable labels; and network and volume definitions unchanged from the last merged configuration that started, because Compose recreates a network or volume whose definition changed, and recreating a volume deletes its data.

A rollback is the same steps with the configuration that last became ready.

`release(unit, contribution)` returns one destructive step, `<id>:drop-databases`, which drops the unit's databases with `DROP DATABASE ... WITH (FORCE)`. Its probe is unknown when Postgres does not run. It refuses upstream's own databases. A unit without databases, such as the SV, has no release steps.

## What a change costs

`classify(before, after)` compares each host's fingerprint from the two records.

| Change | Restarts | Expected seconds | Class |
| --- | --- | --- | --- |
| First start (`before` is null) | None | 135 + 10 per validator | safe |
| Same configuration | None | 0 | safe |
| Any change to the set of nodes | `canton`, `splice` | 90 + 10 per validator | disruptive |

Postgres never restarts for a change to the set of nodes. The times are slightly above what the spike measured (PLAN.md section 3, spike F14 to F16).

## Decisions

**The layout keeps its own record of each rendering.** `config/<hash>/layout.json` lists the units, their endpoints and databases, each service's fingerprint, and the estimates. The steps and `classify` read it from `rendered.files`, because `RenderedLayout` does not say which units a configuration holds.

**A unit's variable goes only to the process whose configuration refers to it.** An onboarding secret reaches the Splice process and not the Canton one, as in the spike.

**Every service gets `restart: "no"`,** including Postgres and the web UIs, where upstream sets no policy. The spike set it only on `canton`, `splice`, and `nginx`.

**Only the `sv` profile is ever used,** also for `stop` and `down`, since no other profile is ever started.

**The wait checks every validator app,** not only the hosts' health: upstream's health checks cover the SV's nodes but none of the generated ones. A host that exits fails the wait at once, so the rollback starts without waiting for the deadline.

## Compared with the spike

`snapshot.test.ts` renders the E12 network with ten validators and compares it with what the spike generated while that network ran (`src/testdata/e12-reference`, secrets and machine paths redacted, and its names given Sandtable's prefixes: the spike ran before the project was named Sandtable, as `wb-e12`). The Splice blocks and both auth files are the same byte for byte. Container names, ports, mounts, heaps, memory limits, and secret variable names are the same. Intended differences:

- The participants' pool settings travel in `ADDITIONAL_CONFIG_SANDTABLE_<UNIT>` variables instead of inside their blocks. The SV's are in `ADDITIONAL_CONFIG_SANDTABLE_<SV UNIT>` instead of `ADDITIONAL_CONFIG_SANDTABLE_SV_POOLS`.
- Every service has `restart: "no"`.
- One more label, `sandtable.dir`.
- The hash covers more than the node configuration files, so the directory names differ.

## Tests

`npm test` from the repository root. Tests use local fakes for the runtime driver and node access (`src/fakes.ts`) and run without Docker. Snapshot files end in `.snap` so that Prettier leaves them as generated. After an intended change to the rendering:

```
SANDTABLE_UPDATE_SNAPSHOTS=1 node --test layouts/shared/src/snapshot.test.ts
```

The qualification suite in `e2e/shared-layout/` runs `docker compose config` on a rendering.
