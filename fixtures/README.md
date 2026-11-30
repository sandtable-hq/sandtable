# fixtures

API responses recorded from a real running network, organized by stack id and then by API:

```
fixtures/<stack-id>/
  ledger-api/
  admin-api/
  splice/
```

Adapter tests and UI tests run against these, so most work needs no running network.

Fixtures are recorded by a tool, never written by hand. Re-record them when a stack is added. They come from local test networks only and must not contain real credentials. Recorder owned by workstream H.
