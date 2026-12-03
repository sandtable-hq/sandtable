# Fixtures for stack splice-0.10.3

Recorded API responses of a local network running this stack (`stacks/splice-0.10.3.json`). Empty so far: no recording has been made yet.

```
ledger-api/   JSON Ledger API of a participant
admin-api/    Canton Admin API, from M3
splice/       validator app, SV app, and Scan HTTP APIs
protos/       unmodified Admin API and Daml-LF .proto files that tests load
dars/         unmodified DARs from the stack's images, for packages/dar and the deploy forms
```

`protos/` holds 22 files copied without change from the verified proto cache: the services the client calls (`TopologyManagerReadService`, `TopologyManagerWriteService`, `SynchronizerConnectivityService`, `ParticipantStatusService`, `TrafficControlService`, and the sequencer's `SequencerTrafficInspectionService` and `SequencerAdministrationService` and the mediator's `MediatorInspectionService`) and every file they import, except the `google/protobuf` ones that the proto loader carries itself. `protos/archive/` holds `daml_lf.proto` and `daml_lf2.proto`, the Daml-LF archive format that `packages/dar` loads. `packages/runtime/src/protos.test.ts` checks each file against `stacks/splice-0.10.3.json`.

`dars/` holds two DARs from the stack's images, with their checksums in `dars/README.md`.

Each recording is one JSON file, `<api>/<name>.json`, written by `FixtureRecorder` in `packages/testkit`. See `fixtures/README.md` for the format and how to record.

## What M1 and M2 need

From PLAN.md section 14. Record each against the E12-style network of the spike (an SV and at least three validators in the shared layout) and name the files as below, so adapter tests can find them.

| API | Recording | Source |
| --- | --- | --- |
| splice | `sv-readyz`, `scan-readyz`, `validator-readyz` | Readiness of the SV app, Scan, and a validator app |
| splice | `onboarding-secret` | `POST /api/sv/v0/devnet/onboard/validator/prepare` |
| splice | `validator-licenses` | Scan's license list, with a removed validator's license in it |
| splice | `validator-user-status` | A validator app's operator party |
| ledger-api | `readyz`, `participant-id`, `connected-synchronizers` | A validator's participant |
| ledger-api | `ledger-end`, `ledger-end-with-synchronizer` | `/v2/state/ledger-end`, without and with the synchronizer id |
| ledger-api | `latest-pruned-offsets` | `/v2/state/latest-pruned-offsets` |
| ledger-api | `parties`, `allocate-party` | Party list and allocation |
| ledger-api | `create-user`, `create-user-exists`, `user-rights`, `grant-rights`, `revoke-rights` | User management, including the answer for a user that exists |
| ledger-api | `upload-dar`, `package-vetting-list` | DAR upload and the vetting of every participant |
| ledger-api | `updates-page`, `updates-page-empty` | `/v2/updates/get-updates-page` with transactions and topology events, and past the end |
| ledger-api | `update-by-id`, `update-by-id-not-found`, `update-by-offset` | Lookups, including `UPDATE_NOT_FOUND` on an uninvolved participant |
| ledger-api | `record-time-to-offset`, `record-time-not-observed-yet`, `record-time-before-join` | The three answers of the conversion (spike, F19) |
| ledger-api | `active-contracts-page` | `/v2/state/active-contracts-page` |
| ledger-api | `submit-and-wait`, `submit-unauthorized` | A submission, and one refused for missing act-as |
| ledger-api | `unauthenticated` | Any request without a token, which the shared layout refuses |
