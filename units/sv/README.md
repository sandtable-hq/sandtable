# @sandtable/unit-sv

The `sv` unit kind: the network's one super validator. It implements `UnitKind<SvUnitSpec>` from `@sandtable/model`.

Upstream LocalNet's own `sv` role files run the SV unmodified: its participant, the sequencer and mediator of the global synchronizer, the SV app, Scan, and the SV's validator app. They found the network on first start. So the SV contributes no configuration blocks. Its contribution says where upstream's nodes are published, gives its participant smaller database pools, and carries its share of the memory estimate.

## What it contributes

| Field | Value |
| --- | --- |
| `canton`, `splice` | `null`: upstream's role files provide both |
| `databases` | None: upstream's Postgres entrypoint creates the SV's databases on first start |
| `ports` | See below |
| `env` | None |
| `additionalConfig.canton` | `canton.participants.sv` pools: `max-connections = 16` and indexer `ingestion-parallelism = 4`, which brought the SV participant from 71 to 35 connections (spike, F18) |
| `memoryMiB` | 4200: the SV and the shared processes at idle (PLAN.md section 3) |
| `databaseConnections` | 227: participant 35, sequencer 64, and 32 each for the mediator, Scan, the SV app, and the SV's validator app |

Ports, published at offsets in the SV's block (block 0) and listening on upstream's numbers inside the shared processes:

| Name | Offset | Upstream port | Protocol |
| --- | --- | --- | --- |
| `ledger-api` | +01 | 4901 | gRPC |
| `admin-api` | +02 | 4902 | gRPC, no auth |
| `validator-api` | +03 | 4903 | HTTP |
| `mediator-admin-api` | +07 | 5007 | gRPC |
| `sequencer-public-api` | +08 | 5008 | gRPC |
| `sequencer-admin-api` | +09 | 5009 | gRPC |
| `scan-api` | +12 | 5012 | HTTP |
| `sv-api` | +14 | 5014 | HTTP |
| `json-api` | +75 | 4975 | HTTP |
| `web-ui` | +80 | 4000 | HTTP: upstream's web server for the SV, Scan, and wallet UIs, routed by host name (`sv.localhost`, `scan.localhost`, `wallet.localhost`) |

These are the ports the spike's E12 network published. The four names not in `ENDPOINT_NAMES` are exported as `SV_EXTRA_ENDPOINT_NAMES`.

## Steps

| Action | Phase | Step | Class |
| --- | --- | --- | --- |
| join | settle | `<id>:wait-ready`: the SV app, Scan, and the SV's validator app answer ready | safe |
| join | settle | `<id>:record-identity`: the participant id and the SV validator app's operator party | safe |
| join | settle | `<id>:create-reader-user`: `st-reader` with `readAsAnyParty` on the SV participant | safe |
| leave | | Throws: a network has exactly one SV, and removing it is destroying the network | |
| seed | | None yet | |

Joining prepares nothing, because the SV founds the network. On a first start, the SV joins before any validator, since a validator's prepare step needs the running SV to issue its onboarding secret.

`probe` asks the participant, the SV app, Scan, and the validator app: `running` when all are ready, `degraded` when some answer and something is not ready, `unknown` when none can be reached.

## Tests

`npm test` from the repository root. The tests use small local fakes for node access and run without Docker.
