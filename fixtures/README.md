# fixtures

API responses recorded from a real running network, organized by stack id and then by API:

```
fixtures/<stack-id>/
  ledger-api/
  admin-api/
  splice/
```

Adapter tests and UI tests run against these, so most work needs no running network.

Fixtures are recorded by the recorder in `packages/testkit`, never written by hand. Re-record them when a stack is added. They come from local test networks only and must not contain real credentials.

Besides plain recordings, collectors need these scenarios, which the testkit builds from recordings: a clean run, a reconnect in the middle of a page, duplicate delivery, a stopped unit, an unauthorized read, a pruned offset, a validator that lags, reassignment events, and topology events in the update stream.

Owned by workstream H.
