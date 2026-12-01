# fixtures

API responses recorded from a real running network, organized by stack id and then by API:

```
fixtures/<stack-id>/
  README.md        what is recorded for this stack, and what still needs recording
  ledger-api/      JSON Ledger API of a participant
  admin-api/       Canton Admin API, from M3
  splice/          validator app, SV app, and Scan
  protos/          unmodified copies of the Admin API and Daml-LF .proto files the tests load
  dars/            unmodified DARs from the stack's images
```

Adapter tests in `packages/canton-client` run against these, so most work needs no running network. Owned by workstream H.

## Format

One file per response, `<api>/<name>.json`:

```json
{
  "name": "ledger-end",
  "api": "ledger-api",
  "request": { "method": "GET", "path": "/v2/state/ledger-end", "body": null },
  "response": { "status": 200, "contentType": "application/json", "body": { "offset": 42 } },
  "recordedAt": "2026-11-30T18:36:44.116Z"
}
```

The path keeps the query and drops the host, so a recording does not depend on the port it was made on.

## Recording

Fixtures are recorded by `FixtureRecorder` in `packages/testkit`, never written by hand. It wraps the `fetch` an adapter uses, so a recording session is the adapter's own calls against a local network:

```ts
const recorder = new FixtureRecorder({ fetch });
const ledger = createLedgerClient({ fetch: recorder.fetchFor("ledger-api"), ... }); // the adapter under test
recorder.name("ledger-end");
await ledger.ledgerEnd([]);
await recorder.save(fixturesDir("<stack-id>"));
```

Tests read them back with `loadRecordings(fixturesDir("<stack-id>"), "ledger-api")` and answer the adapter with `replayFetch(recordings)`.

Re-record when a stack is added. Recordings come from local test networks only and must not contain credentials. The recorder keeps no request headers, replaces values under keys that name a token, secret, password, key, credential, or cookie, and replaces strings shaped like a JWT. It refuses to save a recording that still looks like it holds one, and a test in `packages/testkit` checks every committed recording for tokens.

Recordings need a running network, so they are made on the maintainer's machine, like the qualification suites, and committed.

## Collector scenarios

Collectors also need the scenarios of PLAN.md section 8.6: a clean run, a reconnect in the middle of a page, duplicate delivery, a stopped unit, an unauthorized read, a pruned offset, a validator that lags, reassignment events, and topology events in the update stream. These are behavior over time rather than single responses, so `collectorScenario(name)` in `packages/testkit` builds each one on the fake nodes, in the model's own types, with the fault and the expected outcome. The fake follows what the spike observed on a real network (F14 to F19), and one of its tests reproduces the E6 observations.

## Not recorded yet

The spike's E6 run kept a summary of what it observed (`.sandtable/spike/results/e6-*.json`), not the raw responses, so there was nothing to copy here. `splice-0.10.3/README.md` lists the recordings M1 and M2 need.

## Proto files

`<stack-id>/protos/` holds the subset of the Admin API's `.proto` files that the gRPC client in `packages/canton-client` loads, and their imports, at their paths inside the `canton` image's `/app/protobuf`. The client's tests load them in place of the cache that `packages/runtime` fills from the image, and serve them from an in-process gRPC server, so the client is tested against the real wire format without Docker.

They are unmodified copies. AGENTS.md forbids keeping modified copies of upstream files, not unmodified ones, and a test in `packages/runtime` (`protos.test.ts`) fails if any of them differs from the checksum the stack manifest pins under `protos`. They are licensed by their own headers (Apache-2.0). To change the subset, copy files from a verified cache (`.sandtable/cache/protos/<stack-id>/`) without editing them.
