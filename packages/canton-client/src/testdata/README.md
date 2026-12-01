# testdata

HTTP exchanges the adapter tests replay through a fake `fetch` (`../test-support.ts`). One file per exchange:

```json
{
  "request": { "method": "GET", "path": "/v2/state/ledger-end", "query": { "synchronizer_id": "..." } },
  "response": { "status": 200, "contentType": "application/json", "body": { "offset": 331 } }
}
```

The fake matches a request by method and path only. `query` and `body` in `request` record what was sent, so a test can compare the request it sees with them. A `body` that is a string is sent as text, anything else as JSON. No file holds a token: request headers are never stored.

`ledger/` holds JSON Ledger API exchanges, `splice/` the validator app, SV app, and Scan.

## Where these came from

**Every file here is synthesized, not recorded.** The spike network that was to be recorded from (`wb-e12`) was down when this package was written: Docker Desktop could not start, and this workstream may not start it. The files were written to stand in until a recording replaces them:

- **Shapes** follow the OpenAPI documents published on docs.canton.network: the JSON Ledger API document, the validator app's `validator-internal.yaml`, and Scan's `scan.yaml`. Required fields are present. Optional fields appear the way the spike saw them, where it saw them.
- **What the spike saw live** (`docs/spike-findings.md`, F14, F15, F16, F19, and its results file for E6) is kept: page items wrapped as `{ update: { Transaction: { value } } }`, the E6 update ids and record times, offsets 324 and 327 on bank-a, a paid traffic cost of 5104 bytes on the transfer offer, `UPDATE_NOT_FOUND` with 404, `RECORD_TIME_NOT_OBSERVED_YET` with 400, offset 1 for a time before the participant joined, the `ledger-end` record time per named synchronizer, the `CanReadAsAnyParty` right shape, participant ids that start with their unit id, operator parties `st-<id>-1::<namespace>`, a removed validator's license staying next to the new one, and the onboarding secret as bare text.
- **Made up**, in the formats above: every fingerprint and contract id, package ids, package names and versions, event payloads, error causes, trace ids, the onboarding secret, and the 401 and 403 bodies (the code `NA` is a guess; the docs give only the cause and `grpcCodeValue`). Error statuses follow the JSON Ledger API's mapping from gRPC codes in its reference.

Not seen live and so only as good as the documents: reassignment and topology updates, `DUPLICATE_COMMAND` and its `completion_offset`, `RECORD_TIME_NOT_FOUND`, `/v0/validator-user`, the paging tokens of every list, and every write.

## Recordings

`recorded/` holds real answers, once someone records them:

```
node packages/canton-client/scripts/record-testdata.ts      defaults: the e12 spike network, port base 21000
npx prettier --write packages/canton-client/src/testdata/recorded
```

The script runs the read-only calls listed in `../read-probes.ts` against a running network, checks each answer against what that call must show (for example, offset 1 for a time before the participant joined), and writes each call's exchanges, as a list, to `recorded/<api>/<name>.json`. It never allocates, creates, grants, uploads, vets, submits, or asks for an onboarding secret. `../recorded.test.ts` then replays every recording through the same call on each test run, so the decoders are checked against what the pinned stack really sends. A call with no recording is reported as skipped.

The synthesized files above stay: they cover the writes and the error cases a read-only recorder cannot provoke, and the unit tests use their fixed values. When a recording shows a synthesized shape is wrong, fix both the decoder and the synthesized file.
