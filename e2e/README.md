# e2e

Conformance suite. It runs against a real network on each supported stack.

Golden scenario:

1. Bring up the `minimal` preset.
2. Add a validator, then remove it.
3. Allocate parties and upload a DAR.
4. Run a two-party workflow.
5. Assert that every adapter function returns well-formed domain objects.

A failing run should point at the adapter or unit kind that broke. These tests need Docker and are kept out of the default test run. Owned by workstream H.
