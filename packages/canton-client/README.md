# @sandtable/canton-client

The only code in the repository that speaks Canton and Splice wire formats. It implements `NodeAccess` from `@sandtable/model` over the JSON Ledger API, the Splice HTTP APIs, and, from M3, the Canton Admin API over gRPC. Everything it returns is a model type, and every failure is a `NodeError`. Unit kinds, layouts, services, and features use `NodeAccess` and never this package's internals.

Node only: it signs tokens with `node:crypto` and speaks gRPC with `@grpc/grpc-js`, loading the Admin API's `.proto` files at run time with `@grpc/proto-loader`.

## Using it

```ts
import { createNodeAccess } from "@sandtable/canton-client";

const nodes = createNodeAccess({
  endpoints: (unit) => snapshot.units.find((u) => u.id === unit)?.endpoints ?? [],
  svUnit: "global",
  signal: operation.signal, // optional: cancels every call made through this NodeAccess
});

const ledger = nodes.ledger("bank-a", { userId: "ledger-api-user" });
const end = await ledger.ledgerEnd([synchronizerId]);
const secret = await nodes.svApp().issueOnboardingSecret();

// With adminProtos, from M3:
const admin = nodes.admin?.("bank-a");
const linked = await admin?.participant.synchronizers();
```

To give it the Admin API, pass the proto folder the runtime fills from the stack's `canton` image. A function is called on the first Admin API call, so a network that has not pulled the image yet only makes those calls fail:

```ts
import { ensureProtoFiles } from "@sandtable/runtime";

createNodeAccess({
  ...,
  adminProtos: async () => (await ensureProtoFiles(stack, join(sandtableDir, "cache", "protos"))).dir,
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `endpoints(unit)` | required | A unit's endpoints, found by the names in `ENDPOINT_NAMES`. Called on every request, so a unit whose ports change is followed |
| `svUnit` | required | The sv unit's id, or a function returning it. `svApp()` and `scan()` use its endpoints |
| `fetch` | global `fetch` | Tests pass a fake |
| `timeoutMs` | 10 000 | Per request, from sending to reading the whole body |
| `longTimeoutMs` | 120 000 | For DAR uploads and submissions, which wait on the ledger |
| `signal` | none | Cancels calls in flight and later ones. Give an operation its own `NodeAccess` to cancel it alone |
| `audience`, `secret` | LocalNet's | Token audience and signing secret |
| `unitOfParticipant(id)` | always null | Fills `VettingEntry.unit` |
| `adminProtos` | none | The Admin API's `.proto` folder, or a function returning it. Without it every Admin API call fails with `unreachable`, code `NO_PROTOS` |
| `adminIdleMs` | 5 000 | How long an Admin API channel stays open without calls |

A gRPC endpoint's `address` is `host:port` on loopback (`127.0.0.1`, `localhost`, or `[::1]`), such as `127.0.0.1:21102`. Any other address, or an Admin API endpoint published as HTTP, is refused with `protocol`, code `BAD_ENDPOINT`, before anything is sent: Admin API channels are insecure because the Admin API has no auth and is published on loopback only (PLAN.md section 6.6).

Every `LedgerApi` call also takes the model's `LedgerCallOptions` last, `{ signal?, timeoutMs? }`, for one call alone: `ledger.updateById(id, filter, { signal, timeoutMs: 5_000 })`. The signal cancels the call's requests, and the call rejects with the signal's reason. The timeout bounds the whole call, every page of a list included, and may only shorten the limits above; running out of time is a `NodeError` "unreachable" with code `TIMEOUT`, as a request's own timeout is. A readiness probe that runs out of time answers not ready.

An HTTP endpoint's `address` is the URL its server listens at, such as `http://127.0.0.1:21175`. The client appends each API's paths, and for the Splice apps their prefix (`/api/validator`, `/api/sv`, `/api/scan`). An address that already ends with the prefix is used as it is.

`signToken(userId)` is exported for code that shows or exports tokens, such as `sandtable env`.

## Layout

```
src/
  access.ts            createNodeAccess: wires endpoints, tokens, and transport into the APIs
  transport.ts         one HTTP request with fetch: timeout, cancellation, "unreachable"
  errors.ts            an error answer to a NodeError reason, keeping the upstream code
  call.ts              one request with its answer decoded or its error mapped; readiness
  wire.ts              checked readers for wire fields; a wrong shape is "protocol"
  paging.ts            reading a paged list to the end
  endpoints.ts         finding a unit's endpoint by name
  tokens.ts            HS256 tokens per actor
  ledger/
    context.ts         LedgerContext: one unit's JSON Ledger API and one actor
    index.ts           LedgerApi, assembled from the area files below, with each call's options
    state.ts           readiness, participant id, connected synchronizers, ledger end, record time to offset
    parties.ts         parties, party allocation
    users.ts           users and rights, deleting a user
    packages.ts        DAR upload, packages, vetting
    updates.ts         update pages, one update by id or offset, active contracts
    update-codec.ts    filters to the wire, updates and events from it
    commands.ts        submission
  splice/
    context.ts         SpliceContext: one Splice app's API
    validator.ts       ValidatorAppApi
    sv.ts              SvAppApi
    scan.ts            ScanApi
  admin/
    protos.ts          loading the services from a folder of .proto files, once, on first use. It
                       loads TopologyManagerWriteService too, which experiments E21 and E22 call
                       through e2e/experiments/admin-wire.ts until milestone B's adapters arrive
    transport.ts       one unary gRPC call, or a server stream read for what the node has now: channel pool, deadline, cancellation
    errors.ts          a gRPC error to a NodeError reason, with Canton's error id as the code
    decode.ts          checked readers for decoded messages: oneofs, enums, timestamps, bytes
    context.ts         AdminContext: one node's Admin API endpoint
    index.ts           AdminApi, assembled from the service files below
    topology.ts        TopologyManagerReadService: stores, and transactions per mapping kind and store
    connectivity.ts    SynchronizerConnectivityService: registered and connected synchronizers, disconnect, reconnect
    status.ts          ParticipantStatusService: status and version
    traffic.ts         TrafficControlService: the participant's traffic state per synchronizer
    sequencer.ts       the SV's sequencer: each event's envelope costs (GetTrafficSummaries) and every member's traffic
    mediator.ts        the SV's mediator: its verdicts, with each view's hash and informees, read from a stream
    test-server.ts     for tests: an in-process gRPC server over the proto fixtures
  testdata/            recorded and synthesized HTTP exchanges, see testdata/README.md
scripts/
  record-testdata.ts   records the read-only calls in src/read-probes.ts against a running network
```

## Conventions for adapter files

Feature verticals add their own adapter functions here, in their own files (PLAN.md section 19). They follow these rules.

**One file per API area.** A Ledger API area goes in `ledger/<area>.ts`, a Splice app's in `splice/<app>.ts`, and an Admin API service in `admin/<service>.ts`. A file holds the functions for one service or one group of endpoints, and its tests sit next to it as `<area>.test.ts`. A vertical does not edit another vertical's file. Changes to shared files (`call.ts`, `errors.ts`, `wire.ts`, `ledger/index.ts`, `access.ts`) are small and named in the vertical's change.

**An adapter function takes a context first.** Ledger API functions take a `LedgerContext`, Splice functions a `SpliceContext`, Admin API functions an `AdminContext`. They make requests only through `ledgerCall`, `spliceCall`, and `adminCall`, never with `fetch` or a gRPC client directly, so every request gets the same timeout, cancellation, token, and error mapping.

```ts
// ledger/<area>.ts
export function connectedSynchronizers(ctx: LedgerContext): Promise<{ alias: string; synchronizerId: string }[]> {
  return ledgerCall(ctx, { method: "GET", path: "/v2/state/connected-synchronizers" }, {
    decode: (response) => { ... read with wire.ts ... },
    recover: (failure) => (failure.code === "SOME_EXPECTED_CODE" ? { value: ... } : null),
  });
}
```

**Explicit actors.** Every Ledger API call is made as the actor the caller passed to `ledger(unit, actor)`. The context holds that actor's token. A function never chooses a user, never falls back to an admin, and never sends a request without a token. A Splice call that needs a token takes an actor the same way. The calls in this package so far are public Splice endpoints and carry none. The Admin API has no auth in any layout (PLAN.md section 6.6), so `admin(unit)` takes no actor and its calls carry no token.

**No wire type leaves the package.** Functions return types from `@sandtable/model`. Wire shapes are read field by field with the readers in `wire.ts`, which throw `NodeError` "protocol" naming the field when a value is not what the API documents. A field that is not used is not checked. If the model has no type for what a function returns, propose the type in `packages/model` first (AGENTS.md), and do not export a wire type in the meantime.

**Errors.** Never throw anything but a `NodeError` for a failure of the node or of its answer. The one exception is cancellation: a call cancelled through the `signal` rejects with the signal's reason. A caller error that never reaches a node, such as a party filter with no parties, is a `TypeError`.

| What happened | Reason | `code` |
| --- | --- | --- |
| Connection refused, reset, DNS failure | `unreachable` | The system code, such as `ECONNREFUSED` |
| No answer within the timeout | `unreachable` | `TIMEOUT` |
| The unit publishes no such endpoint | `unreachable` | `NO_ENDPOINT` |
| The endpoint's address is not an HTTP URL | `protocol` | `BAD_ENDPOINT` |
| 401, 403, gRPC `UNAUTHENTICATED` or `PERMISSION_DENIED` | `unauthorized` | Upstream's |
| 404, gRPC `NOT_FOUND`, a code ending in `_NOT_FOUND` | `not-found` | Upstream's |
| 409, gRPC `ALREADY_EXISTS` or `ABORTED`, a code ending in `_ALREADY_EXISTS`, `DUPLICATE_COMMAND` | `conflict` | Upstream's |
| 502, 503, 504, gRPC `UNAVAILABLE` | `unreachable` | Upstream's, if any |
| Another 4xx with an error body the API documents | `rejected` | Upstream's |
| Anything else: a 5xx, a body that is not the documented error, a success body of the wrong shape | `protocol` | Upstream's, if any |

For the Admin API, a gRPC status maps the same way: `UNAUTHENTICATED` and `PERMISSION_DENIED` to `unauthorized`; `NOT_FOUND` or an id ending in `_NOT_FOUND` to `not-found`; `ALREADY_EXISTS`, `ABORTED`, or an id ending in `_ALREADY_EXISTS` to `conflict`; `UNAVAILABLE`, `DEADLINE_EXCEEDED` (code `TIMEOUT`), and `CANCELLED` by the server to `unreachable`; `INVALID_ARGUMENT`, `FAILED_PRECONDITION`, `OUT_OF_RANGE`, and `RESOURCE_EXHAUSTED` to `rejected`; anything else, `UNIMPLEMENTED` included, to `protocol`. The message names the call, the node, the address, and the status by name and number. `code` is Canton's error id, read from the `google.rpc.ErrorInfo` in the `grpc-status-details-bin` trailer and otherwise from the start of the status message (`<ID>(<category>,<correlation id>): ...`), and for a refused connection the system code, such as `ECONNREFUSED`. No protos is `unreachable`, code `NO_PROTOS`; protos without a method the adapter calls is `protocol`, code `BAD_PROTOS`.

The rules are checked in that order. The JSON Ledger API's error body is `JsCantonError` (`code`, `cause`, `context`, `grpcCodeValue`). The Splice APIs' is `{ "error": "<message>" }`, with no code.

An expected error is turned into a result with `recover`, and only on its documented code, never on a bare status: `UPDATE_NOT_FOUND` becomes `null`, `USER_ALREADY_EXISTS` becomes `created: false`, `RECORD_TIME_NOT_OBSERVED_YET` becomes `not-observed-yet`. A 404 without that code can mean a wrong address, and a reader must then report unknown, not absent (AGENTS.md). Where an endpoint says more than the general rule, `reason` overrides it: `submit` reports every refusal, a missing contract included, as `rejected`.

**Readiness.** `ready()` is true on 200 and false on 503, on no answer, and on a unit without the endpoint. It throws on anything that points to a misconfiguration, such as 401 or 404.

**Paged lists** are read to the end with `allPages`, which stops with a protocol error on a repeated token or after 1000 pages.

**Unstable APIs.** A function that uses a Splice `*-internal` API says so in a comment starting with "Unstable", and needs a qualification suite that calls it (AGENTS.md). Today that is `operatorParty`, through `/api/validator/v0/validator-user`.

**Version strings** do not appear here, in code or comments. They belong to `stacks/`.

**Tests** run without a network. They replay HTTP exchanges from `src/testdata/` through a fake `fetch` (`src/test-support.ts`), cover every function and every error the function handles itself, and check what was sent as well as what was returned. Admin API tests start an in-process gRPC server on `127.0.0.1` and an ephemeral port (`src/admin/test-server.ts`) that loads the committed proto fixtures (`fixtures/<stack>/protos/`) and answers with canned messages, so requests and answers cross the real wire format. A new read-only call also gets a row in `src/read-probes.ts`, so it is recorded and checked against a live network by the recorder; the recorder speaks HTTP only, so Admin API reads are checked by the qualification scenario `e2e/topology/admin.qual.ts` instead.

**Admin API messages** are decoded by the proto loader into objects with lowerCamelCase fields, 64-bit integers as decimal strings, enums by name, bytes as Buffers, and every oneof's property naming its set member. The readers in `admin/decode.ts` check them field by field, as `wire.ts` does for JSON. Times are RFC 3339 in UTC with six fractional digits, the precision Canton keeps, so they sort as strings. A topology row's `key` joins what upstream makes the mapping unique by with ` / `; a key's `digest` is a sha256 of its bytes computed here, not Canton's fingerprint.

## What was verified, and how

The live network was down while this package was written, so nothing here has been called against a node by this package yet. The table says what each part rests on.

| Part | Source |
| --- | --- |
| Token claims, secret, audience | Upstream LocalNet's auth config and console script in the pinned files, and the spike's calls (F14, F19) |
| Endpoint paths and request bodies of the reads | The spike's calls on a live network (E4 to E6, E12): readiness, participant id, connected synchronizers, parties, ledger end with `synchronizer_id`, get-updates-page, update by id and by offset, record-time conversion, vetting list, Scan's licenses, the onboarding secret |
| Answers the spike recorded | F19: page items as `{ update: { Transaction: { value } } }`, events as `{ CreatedEvent: {...} }`, `UPDATE_NOT_FOUND`, `RECORD_TIME_NOT_OBSERVED_YET`, offset 1 before the participant joined, record times from ledger end, `CanReadAsAnyParty` as `{ kind: { CanReadAsAnyParty: { value: {} } } }`, `USER_ALREADY_EXISTS`. F16: a removed validator's license remains |
| Everything else | The JSON Ledger API OpenAPI document and reference on docs.canton.network (the published one is a patch release newer than the pinned stack), `validator-internal.yaml` and `scan.yaml`, the command deduplication guide, and the error code reference |

Not verified on a live network: reassignment and topology updates in a page, the `includeReassignments` and `includeTopologyEvents` parts of the update format, paging tokens of every list, `DUPLICATE_COMMAND`'s `completion_offset` and the recovery through it, `RECORD_TIME_NOT_FOUND`, the 401 and 403 bodies, `/v0/validator-user`, every write (party allocation, users, rights, DAR upload, submission), and ledger end with more than one synchronizer. `src/testdata/README.md` says which fixture values are made up. Running `scripts/record-testdata.ts` against a network checks the reads.

### The Admin API

Nothing in `admin/` has been called against a node yet: the shapes come from the stack's `.proto` files and their comments, and the tests serve those shapes over real gRPC. What a live node must still confirm, each also noted in its file:

- That a topology range with neither bound returns a store's whole history, and that the unspecified operation filters nothing.
- Whether `ListAvailableStores` names the authorized store, and whether it names synchronizer stores by logical or physical id. The authorized store is added either way, and both ids are handled.
- Which party-to-participant item a node sends to a client that sends no `client_version`. Both the v30 item (onboarding flag) and the v31 item (hosting state) are read.
- Canton's error id in the `grpc-status-details-bin` trailer and in the status message.
- That `TrafficState.timestamp` counts microseconds since the epoch.
- What `DisconnectSynchronizer` answers for an alias that is not connected, and whether the validator app reconnects a participant that was disconnected (PLAN.md section 6.7, spike E13).
- That the sequencer's and mediator's Admin APIs serve `TopologyManagerReadService` on the endpoints the sv unit publishes.

The qualification scenario `e2e/topology/admin.qual.ts` checks these against a running network, through this client directly and through the daemon, and prints as diagnostics what it records rather than asserts. The disconnect questions are its opt-in E13 test (`SANDTABLE_QUAL_OFFLINE=<validator>`), the only part that changes a node.

## Tests

```
node --test "packages/canton-client/**/*.test.ts"       this package
npm test                                                every test in the repository
```
