# e2e/shared-layout

Qualification suites for the shared layout (`layouts/shared`). They need Docker and are kept out of `npm test`: their file names end in `.qual.ts`, not `.test.ts`.

| Suite | Needs | Proves |
| --- | --- | --- |
| `render.qual.ts` | The Docker client with Compose, and the pinned upstream files | The upstream files match the stack manifest's checksums. For `minimal` and `ten-validators`, with the SV alone and with every validator, Compose resolves the rendering and the merged configuration keeps every rule of PLAN.md section 6.3: names, ports on loopback, restart policy, the include-slot mount, both validator roles off, networks and volumes scoped to the network. Onboarding secrets reach the Splice process only, with a dollar sign intact |

`render.qual.ts` runs `docker compose config` only. It starts no container, pulls no image, and needs no running Docker daemon.

```
node --test e2e/shared-layout/render.qual.ts
```

The upstream files are read from `.sandtable/cache/upstream/<stack id>` in the main checkout, or from `SANDTABLE_UPSTREAM_DIR`.

Still to write, with the operation engine: the lifecycle suite of PLAN.md section 16, which brings `minimal` up, adds validators in one plan, parks and brings one back, removes and re-adds one, and rolls back an invalid one.

Owned by workstream A.
