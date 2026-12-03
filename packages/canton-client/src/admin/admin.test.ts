// The Admin API adapters against an in-process gRPC server that loads the committed proto fixtures,
// so requests and answers cross the real wire format. The answers are canned: their ids, keys, and
// times are made up in the formats the protos and the JSON Ledger API recordings use, not recorded
// from a node (see README.md, "What was verified, and how").

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { Metadata, status } from "@grpc/grpc-js";
import { NodeError, type Endpoint, type NodeAccess, type TopologyTransaction } from "@sandtable/model";
import { createNodeAccess } from "../access.ts";
import { microsToIso, timestampToWire } from "./decode.ts";
import { errorInfoReason } from "./errors.ts";
import { channelPool } from "./transport.ts";
import { protoFixtureDir, startAdminServer, statusDetails, ts, type AdminTestServer, type Handlers } from "./test-server.ts";

const SYNC = "global-domain::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49";
const BANK_A = "bank-a::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf";
const SV = "sv::1220aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233";
const ALICE = "alice::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf";
const SEQ = "sequencer::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49";
const MED = "mediator::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49";
const KEY = Buffer.from("made-up public key bytes");
const KEY_DIGEST = createHash("sha256").update(KEY).digest("hex");
const HASH = Buffer.from("1220c0ffee", "hex");
const VIEW_0 = Buffer.from("1220a0a0", "hex");
const VIEW_1 = Buffer.from("1220a1a1", "hex");
const CAROL = "carol::1220cc11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233";
const VERDICT_1 = {
  submittingParties: [ALICE],
  submittingParticipantUid: BANK_A,
  verdict: "VERDICT_RESULT_REJECTED",
  finalizationTime: ts("2026-12-02T10:00:01.400000Z"),
  recordTime: ts("2026-12-02T10:00:01.123456Z"),
  mediatorGroup: 0,
  updateId: "1220beef01",
};
const VERDICT_2 = {
  submittingParties: [ALICE],
  submittingParticipantUid: BANK_A,
  verdict: "VERDICT_RESULT_ACCEPTED",
  finalizationTime: ts("2026-12-02T10:00:02.600000Z"),
  recordTime: ts("2026-12-02T10:00:02.250000Z"),
  mediatorGroup: 0,
  transactionViews: {
    views: {
      1: { informees: [CAROL], confirmingParties: [], subViews: [], viewHash: VIEW_1 },
      0: { informees: [ALICE, CAROL], confirmingParties: [{ parties: [ALICE], threshold: 1 }], subViews: [1], viewHash: VIEW_0 },
    },
    rootViews: [0],
  },
  updateId: "1220beef02",
};

function context(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    store: { synchronizer: { id: SYNC } },
    sequenced: ts("2026-11-30T12:00:00.123456Z"),
    validFrom: ts("2026-11-30T12:00:00.373456Z"),
    validUntil: null,
    operation: "TOPOLOGY_CHANGE_OP_ADD_REPLACE",
    transactionHash: HASH,
    serial: 1,
    signedByFingerprints: ["1220aa11"],
    ...overrides,
  };
}

const signingKey = {
  format: "CRYPTO_KEY_FORMAT_DER_X509_SUBJECT_PUBLIC_KEY_INFO",
  publicKey: KEY,
  usage: ["SIGNING_KEY_USAGE_NAMESPACE"],
  keySpec: "SIGNING_KEY_SPEC_EC_CURVE25519",
};

const handlers: Handlers = {
  topology: {
    ListAvailableStores: () => ({ storeIds: [{ authorized: {} }, { synchronizer: { physicalId: `${SYNC}::34-0` } }] }),
    ListNamespaceDelegation: () => ({
      results: [
        { context: context({ store: { authorized: {} }, sequenced: null }), v30: { namespace: "1220aa11", targetKey: signingKey, canSignAllMappings: {} } },
        {
          context: context({ serial: 2, validFrom: ts("2026-11-30T12:00:01Z") }),
          v30: { namespace: "1220bb22", targetKey: signingKey, canSignSpecificMapings: { mappings: ["TOPOLOGY_MAPPING_CODE_PARTY_TO_PARTICIPANT"] } },
        },
        { context: context({ validFrom: ts("2026-11-30T11:00:00Z") }), v30: { namespace: "1220cc33", targetKey: signingKey, isRootDelegation: false } },
      ],
    }),
    ListOwnerToKeyMapping: () => ({
      results: [
        {
          context: context(),
          v30: {
            member: `PAR::${BANK_A}`,
            publicKeys: [{ signingPublicKey: { ...signingKey, usage: ["SIGNING_KEY_USAGE_PROTOCOL"] } }, { encryptionPublicKey: { publicKey: KEY } }],
          },
        },
      ],
    }),
    ListSynchronizerTrustCertificate: () => ({
      results: [
        {
          context: context(),
          item: { participantUid: BANK_A, synchronizerId: SYNC, featureFlags: ["PARTICIPANT_FEATURE_FLAG_ENABLE_MULTI_SYNCHRONIZER"] },
        },
      ],
    }),
    ListVettedPackages: () => ({
      results: [
        {
          context: context({ serial: 3, validUntil: ts("2026-11-30T13:00:00Z") }),
          item: { participantUid: BANK_A, packageIds: ["aa01"], packages: [{ packageId: "bb02", validFromInclusive: ts("2026-12-01T00:00:00Z") }] },
        },
      ],
    }),
    ListPartyToParticipant: () => ({
      results: [
        {
          context: context(),
          v30: {
            party: ALICE,
            threshold: 1,
            participants: [
              { participantUid: BANK_A, permission: "PARTICIPANT_PERMISSION_SUBMISSION" },
              { participantUid: SV, permission: "PARTICIPANT_PERMISSION_OBSERVATION", onboarding: {} },
            ],
          },
        },
        {
          context: context({ serial: 2, validFrom: ts("2026-11-30T12:05:00Z") }),
          v31: {
            party: ALICE,
            threshold: 1,
            participants: [{ participantUid: BANK_A, permission: "PARTICIPANT_PERMISSION_CONFIRMATION", state: "HOSTING_STATE_NOMINATED" }],
          },
        },
      ],
    }),
    ListSynchronizerParametersState: () => ({
      results: [
        {
          context: context({ store: { synchronizer: { physicalId: `${SYNC}::34-0` } }, validFrom: ts("2026-11-30T11:00:00Z") }),
          item: { maxRequestSize: 10485760 },
        },
        {
          context: context({ store: { synchronizer: { physicalId: `${SYNC}::34-0` } }, serial: 2 }),
          item: {
            maxRequestSize: 10485760,
            trafficControl: {
              maxBaseTrafficAmount: "400000",
              maxBaseTrafficAccumulationDuration: { seconds: "1200", nanos: 0 },
              readVsWriteScalingFactor: 4,
              setBalanceRequestSubmissionWindowSize: { seconds: "300", nanos: 0 },
              enforceRateLimiting: true,
              freeConfirmationResponses: true,
            },
          },
        },
      ],
    }),
    ListMediatorSynchronizerState: () => ({
      results: [{ context: context(), item: { synchronizerId: SYNC, group: 0, threshold: 1, active: [MED], observers: [] } }],
    }),
    ListSequencerSynchronizerState: () => ({ results: [{ context: context(), item: { synchronizerId: SYNC, threshold: 1, active: [SEQ], observers: [] } }] }),
  },
  connectivity: {
    ListRegisteredSynchronizers: () => ({
      results: [
        {
          config: {
            synchronizerAlias: "global",
            sequencerConnections: {
              sequencerConnections: [{ alias: "DefaultSequencer", grpc: { connections: ["http://canton:5008"] } }],
              sequencerTrustThreshold: 1,
            },
            manualConnect: false,
          },
          connected: true,
          physicalSynchronizerId: `${SYNC}::34-0`,
          status: "STATUS_ACTIVE",
        },
        { config: { synchronizerAlias: "private", manualConnect: true }, connected: false, status: "STATUS_INACTIVE" },
      ],
    }),
    ListConnectedSynchronizers: () => ({
      connectedSynchronizers: [{ synchronizerAlias: "global", synchronizerId: SYNC, physicalSynchronizerId: `${SYNC}::34-0`, healthy: true }],
    }),
    DisconnectSynchronizer: () => ({}),
    ReconnectSynchronizer: (request) => ({ connectedSuccessfully: request.synchronizerAlias === "global" }),
  },
  status: {
    ParticipantStatus: () => ({
      status: {
        commonStatus: {
          uid: BANK_A,
          uptime: { seconds: "3600", nanos: 0 },
          ports: { admin: 20102 },
          active: true,
          components: [
            { name: "db-storage", ok: {} },
            { name: "sequencer-client", degraded: { description: "one connection is down" }, labels: { synchronizer: SYNC } },
          ],
          version: "made-up-version",
        },
        connectedSynchronizers: [{ physicalSynchronizerId: `${SYNC}::34-0`, health: "HEALTH_HEALTHY" }],
        active: true,
        supportedProtocolVersions: [34],
      },
    }),
  },
  topologyWrite: {
    Authorize: () => ({ transaction: { transaction: Buffer.from("made-up transaction"), signatures: [], proposal: true, multiTransactionSignatures: [] } }),
  },
  traffic: {
    TrafficControlState: () => ({
      trafficState: {
        extraTrafficPurchased: "200000",
        extraTrafficConsumed: "5104",
        baseTrafficRemainder: "394896",
        lastConsumedCost: "0",
        timestamp: "1764504000123456",
      },
    }),
  },
  // F27's transaction "alice sends 25 to carol": four envelopes, two of them views, 6,790 in all.
  // The sequencer answers out of order, to show the client sorts.
  sequencerTraffic: {
    GetTrafficSummaries: () => ({
      summary: [
        {
          sequencingTime: ts("2026-12-02T10:00:02.250000Z"),
          totalTrafficCost: "6790",
          envelopes: [
            { envelopeTrafficCost: "1446", viewHashes: [] },
            { envelopeTrafficCost: "146", viewHashes: [] },
            { envelopeTrafficCost: "3014", viewHashes: [VIEW_0] },
            { envelopeTrafficCost: "2184", viewHashes: [VIEW_1] },
          ],
        },
        { sequencingTime: ts("2026-12-02T10:00:01.123456Z"), totalTrafficCost: "146", envelopes: [{ envelopeTrafficCost: "146", viewHashes: [] }] },
      ],
    }),
  },
  sequencerAdmin: {
    TrafficControlState: () => ({
      trafficStates: {
        [`PAR::${BANK_A}`]: {
          extraTrafficPurchased: "0",
          extraTrafficConsumed: "0",
          baseTrafficRemainder: "393210",
          lastConsumedCost: "6790",
          timestamp: "1764669602250000",
        },
        [`MED::${MED}`]: {
          extraTrafficPurchased: "0",
          extraTrafficConsumed: "0",
          baseTrafficRemainder: "400000",
          lastConsumedCost: "0",
          timestamp: "1764669602250000",
          serial: 3,
        },
        // Unlimited, as Splice gives the SV's participant: a count past what a number holds exactly.
        [`PAR::${SV}`]: {
          extraTrafficPurchased: "9223372036854775807",
          extraTrafficConsumed: "1200",
          baseTrafficRemainder: "400000",
          lastConsumedCost: "0",
          timestamp: "1764669602250000",
        },
      },
    }),
  },
  // Without a start time: two verdicts, then the stream's end marker. With one: the later verdict,
  // and the stream stays open, as a live one does.
  mediatorInspection: {
    Verdicts: (request) =>
      request.mostRecentlyReceivedRecordTime === null || request.mostRecentlyReceivedRecordTime === undefined
        ? {
            stream: [
              { verdict: VERDICT_1 },
              { verdict: VERDICT_2 },
              { complete: { passedLsuTime: { upgradeTime: ts("2026-12-02T11:00:00Z"), successorPhysicalSynchronizerId: `${SYNC}::34-1` } } },
              { verdict: VERDICT_2 },
            ],
          }
        : { stream: [{ verdict: VERDICT_2 }], open: true },
  },
};

let server: AdminTestServer;
let nodes: NodeAccess;
let protos: string;

function endpoints(address: string): Endpoint[] {
  return [
    { name: "admin-api", address, protocol: "grpc", auth: "none" },
    { name: "sequencer-admin-api", address, protocol: "grpc", auth: "none" },
    { name: "mediator-admin-api", address, protocol: "grpc", auth: "none" },
  ];
}

before(async () => {
  protos = await protoFixtureDir();
  server = await startAdminServer(handlers, protos);
  nodes = createNodeAccess({ endpoints: () => endpoints(server.address), svUnit: "global", adminProtos: protos, timeoutMs: 2000 });
});

after(async () => {
  await server.stop();
});

function admin(access: NodeAccess = nodes) {
  assert.ok(access.admin, "createNodeAccess provides the Admin API");
  return access.admin("global");
}

function lastRequest(method: string): Record<string, unknown> {
  const call = server.calls.filter((entry) => entry.method === method).at(-1);
  assert.ok(call, `${method} was called`);
  return call.request;
}

async function rejectsWith(promise: Promise<unknown>, reason: NodeError["reason"], code: string | null, message?: RegExp): Promise<NodeError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof NodeError, `expected a NodeError, got ${String(error)}`);
    assert.equal(error.reason, reason, error.message);
    assert.equal(error.code, code, error.message);
    if (message) assert.match(error.message, message);
    return error;
  }
  assert.fail("expected the call to fail");
}

// ---------------------------------------------------------------------------------------------
// Topology

test("stores: the authorized store first, then the synchronizer stores as the node names them", async () => {
  assert.deepEqual(await admin().participant.topology.stores(), [
    { kind: "authorized" },
    { kind: "synchronizer", synchronizerId: `${SYNC}::34-0`, physical: true },
  ]);
});

test("a history read sends the store, an open range, no operation filter, and the kind's filter field", async () => {
  await admin().participant.topology.transactions({
    store: { kind: "synchronizer", synchronizerId: SYNC, physical: false },
    mapping: "party-to-participant",
    filter: "alice",
    time: "history",
  });
  const request = lastRequest("ListPartyToParticipant");
  assert.equal(request.filterParty, "alice");
  assert.equal(request.filterParticipant, "");
  const base = request.baseQuery as Record<string, unknown>;
  assert.deepEqual(base.store, { synchronizer: { id: SYNC, kind: "id" }, store: "synchronizer" });
  assert.equal(base.timeQuery, "range");
  assert.deepEqual(base.range, { from: null, until: null });
  assert.equal(base.operation, "TOPOLOGY_CHANGE_OP_UNSPECIFIED");
  assert.equal(base.proposals, false);
});

test("a head read asks for the head state; a physical store is named by its physical id", async () => {
  await admin().sequencer.topology.transactions({
    store: { kind: "synchronizer", synchronizerId: `${SYNC}::34-0`, physical: true },
    mapping: "sequencer-state",
    proposals: true,
  });
  const request = lastRequest("ListSequencerSynchronizerState");
  const base = request.baseQuery as Record<string, unknown>;
  assert.equal(base.timeQuery, "headState");
  assert.deepEqual(base.store, { synchronizer: { physicalId: `${SYNC}::34-0`, kind: "physicalId" }, store: "synchronizer" });
  assert.equal(base.proposals, true);
  assert.equal(request.filterSynchronizerId, "");
});

test("namespace delegations: key by namespace and target key, restrictions, oldest first", async () => {
  const rows = await admin().participant.topology.transactions({ store: { kind: "authorized" }, mapping: "namespace-delegation" });
  assert.deepEqual(
    rows.map((row) => [row.key, row.content.kind === "namespace-delegation" ? row.content.restriction : null]),
    [
      [`1220cc33 / ${KEY_DIGEST}`, { kind: "all-but-namespace-delegations" }],
      [`1220aa11 / ${KEY_DIGEST}`, { kind: "all" }],
      [`1220bb22 / ${KEY_DIGEST}`, { kind: "only", mappings: ["PARTY_TO_PARTICIPANT"] }],
    ],
  );
  const first = rows[1]!;
  assert.deepEqual(first.store, { kind: "authorized" });
  assert.equal(first.sequenced, null);
  assert.equal(first.validFrom, "2026-11-30T12:00:00.373456Z");
  assert.equal(first.hash, "1220c0ffee");
  assert.deepEqual(first.signedBy, ["1220aa11"]);
  assert.deepEqual(first.content.kind === "namespace-delegation" && first.content.target, { purpose: "signing", digest: KEY_DIGEST, usage: ["namespace"] });
});

test("owner-to-key, trust certificates, mediator and sequencer states", async () => {
  const topology = admin().participant.topology;
  const store = { kind: "synchronizer", synchronizerId: SYNC, physical: false } as const;
  const [owner] = await topology.transactions({ store, mapping: "owner-to-key" });
  assert.equal(owner?.key, `PAR::${BANK_A}`);
  assert.deepEqual(owner?.content, {
    kind: "owner-to-key",
    member: `PAR::${BANK_A}`,
    keys: [
      { purpose: "signing", digest: KEY_DIGEST, usage: ["protocol"] },
      { purpose: "encryption", digest: KEY_DIGEST, usage: [] },
    ],
  });
  const [certificate] = await topology.transactions({ store, mapping: "synchronizer-trust-certificate" });
  assert.equal(certificate?.key, `${BANK_A} / ${SYNC}`);
  assert.deepEqual(certificate?.content, {
    kind: "synchronizer-trust-certificate",
    participant: BANK_A,
    synchronizerId: SYNC,
    featureFlags: ["enable-multi-synchronizer"],
  });
  assert.deepEqual(certificate?.store, store);
  const [mediators] = await topology.transactions({ store, mapping: "mediator-state" });
  assert.equal(mediators?.key, `${SYNC} / 0`);
  assert.deepEqual(mediators?.content, { kind: "mediator-state", synchronizerId: SYNC, group: 0, threshold: 1, active: [MED], observers: [] });
  const [sequencers] = await topology.transactions({ store, mapping: "sequencer-state" });
  assert.deepEqual(sequencers?.content, { kind: "sequencer-state", synchronizerId: SYNC, threshold: 1, active: [SEQ], observers: [] });
});

test("vetted packages: the deprecated list is unbounded; validity bounds are kept", async () => {
  const [row] = await admin().participant.topology.transactions({ store: { kind: "authorized" }, mapping: "vetted-packages", filter: BANK_A });
  assert.equal(lastRequest("ListVettedPackages").filterParticipant, BANK_A);
  assert.equal(row?.serial, 3);
  assert.equal(row?.validUntil, "2026-11-30T13:00:00.000000Z");
  assert.deepEqual(row?.content, {
    kind: "vetted-packages",
    participant: BANK_A,
    packages: [
      { packageId: "aa01", validFrom: null, validUntil: null },
      { packageId: "bb02", validFrom: "2026-12-01T00:00:00.000000Z", validUntil: null },
    ],
  });
});

test("party-to-participant: v30 items with the onboarding flag and v31 items with hosting states", async () => {
  const rows: TopologyTransaction[] = await admin().participant.topology.transactions({
    store: { kind: "synchronizer", synchronizerId: SYNC, physical: false },
    mapping: "party-to-participant",
  });
  assert.deepEqual(
    rows.map((row) => [row.key, row.serial, row.content]),
    [
      [
        ALICE,
        1,
        {
          kind: "party-to-participant",
          party: ALICE,
          threshold: 1,
          participants: [
            { participant: BANK_A, permission: "submission", state: "active" },
            { participant: SV, permission: "observation", state: "onboarding" },
          ],
        },
      ],
      [
        ALICE,
        2,
        { kind: "party-to-participant", party: ALICE, threshold: 1, participants: [{ participant: BANK_A, permission: "confirmation", state: "nominated" }] },
      ],
    ],
  );
});

test("a value the protos say a node never sends is a protocol error naming the call", async () => {
  const odd = await startAdminServer(
    {
      topology: {
        ListSequencerSynchronizerState: () => ({
          results: [{ context: { ...context(), operation: "TOPOLOGY_CHANGE_OP_UNSPECIFIED" }, item: { synchronizerId: SYNC } }],
        }),
        ListMediatorSynchronizerState: () => ({ results: [{ context: { ...context(), validFrom: null }, item: { synchronizerId: SYNC } }] }),
      },
    },
    protos,
  );
  try {
    const access = createNodeAccess({ endpoints: () => endpoints(odd.address), svUnit: "global", adminProtos: protos });
    const store = { kind: "authorized" } as const;
    await rejectsWith(
      admin(access).sequencer.topology.transactions({ store, mapping: "sequencer-state" }),
      "protocol",
      null,
      /ListSequencerSynchronizerState.*TOPOLOGY_CHANGE_OP_UNSPECIFIED/,
    );
    await rejectsWith(admin(access).mediator.topology.transactions({ store, mapping: "mediator-state" }), "protocol", null, /expected "validFrom" to be set/);
  } finally {
    await odd.stop();
  }
});

// ---------------------------------------------------------------------------------------------
// Connectivity, status, traffic

test("synchronizers: registrations merged with the connected list, the inactive one included", async () => {
  assert.deepEqual(await admin().participant.synchronizers(), [
    {
      alias: "global",
      synchronizerId: SYNC,
      physicalSynchronizerId: `${SYNC}::34-0`,
      connected: true,
      healthy: true,
      manualConnect: false,
      status: "active",
      sequencers: ["http://canton:5008"],
    },
    {
      alias: "private",
      synchronizerId: null,
      physicalSynchronizerId: null,
      connected: false,
      healthy: null,
      manualConnect: true,
      status: "inactive",
      sequencers: [],
    },
  ]);
  assert.equal(lastRequest("ListRegisteredSynchronizers").allStatuses, true);
});

test("disconnect and reconnect go by alias; reconnecting does not retry", async () => {
  await admin().participant.disconnect("global");
  assert.equal(lastRequest("DisconnectSynchronizer").synchronizerAlias, "global");
  assert.equal(await admin().participant.reconnect("global"), true);
  assert.deepEqual(lastRequest("ReconnectSynchronizer"), { synchronizerAlias: "global", retry: false });
  assert.equal(await admin().participant.reconnect("private"), false);
});

test("status: running with its version, uptime, synchronizers, and components", async () => {
  assert.deepEqual(await admin().participant.status(), {
    state: "running",
    uid: BANK_A,
    version: "made-up-version",
    active: true,
    uptimeSeconds: 3600,
    synchronizers: [{ physicalSynchronizerId: `${SYNC}::34-0`, healthy: true }],
    components: [
      { name: "db-storage", health: "ok", description: null },
      { name: "sequencer-client", health: "degraded", description: "one connection is down" },
    ],
  });
});

test("status: a node waiting for initialization", async () => {
  const waiting = await startAdminServer(
    { status: { ParticipantStatus: () => ({ notInitialized: { active: true, waitingForExternalInput: "WAITING_FOR_EXTERNAL_INPUT_ID", version: "v" } }) } },
    protos,
  );
  try {
    const access = createNodeAccess({ endpoints: () => endpoints(waiting.address), svUnit: "global", adminProtos: protos });
    assert.deepEqual(await admin(access).participant.status(), {
      state: "not-initialized",
      uid: null,
      version: "v",
      active: true,
      uptimeSeconds: null,
      synchronizers: [],
      components: [],
    });
  } finally {
    await waiting.stop();
  }
});

test("traffic: 64-bit counters as numbers, the time from microseconds, no serial before a top-up", async () => {
  assert.deepEqual(await admin().participant.traffic(SYNC), {
    synchronizerId: SYNC,
    extraTrafficPurchased: 200000,
    extraTrafficConsumed: 5104,
    baseTrafficRemainder: 394896,
    lastConsumedCost: 0,
    at: "2025-11-30T12:00:00.123456Z",
    serial: null,
  });
  assert.equal(lastRequest("TrafficControlState").synchronizerId, SYNC);
});

test("hosting: a proposal the participant signs with its own keys, not required to be fully authorized", async () => {
  await admin().participant.proposeHosting({
    store: { kind: "synchronizer", synchronizerId: SYNC, physical: false },
    party: ALICE,
    serial: 2,
    threshold: 1,
    hosts: [
      { participant: BANK_A, permission: "submission" },
      { participant: SV, permission: "observation" },
    ],
  });
  const request = lastRequest("Authorize") as {
    proposal: { change: string; serial: number; v30: unknown };
    mustFullyAuthorize: boolean;
    signedBy: string[];
    store: unknown;
  };
  assert.equal(request.proposal.change, "TOPOLOGY_CHANGE_OP_ADD_REPLACE");
  assert.equal(request.proposal.serial, 2);
  assert.deepEqual(request.proposal.v30, {
    mapping: "partyToParticipant",
    partyToParticipant: {
      party: ALICE,
      threshold: 1,
      participants: [
        { participantUid: BANK_A, permission: "PARTICIPANT_PERMISSION_SUBMISSION", onboarding: null },
        { participantUid: SV, permission: "PARTICIPANT_PERMISSION_OBSERVATION", onboarding: null },
      ],
    },
  });
  assert.equal(request.mustFullyAuthorize, false);
  assert.deepEqual(request.signedBy, []);
  assert.deepEqual(request.store, { store: "synchronizer", synchronizer: { kind: "id", id: SYNC } });
});

// ---------------------------------------------------------------------------------------------
// Errors and transport

function failing(code: number, details: string, metadata?: Metadata): Handlers {
  return {
    connectivity: {
      ListConnectedSynchronizers: () => ({ error: { code, details, ...(metadata ? { metadata } : {}) } }),
      ListRegisteredSynchronizers: () => ({ results: [] }),
    },
  };
}

async function withServer<T>(serverHandlers: Handlers, run: (access: NodeAccess) => Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
  const one = await startAdminServer(serverHandlers, protos);
  try {
    return await run(
      createNodeAccess({ endpoints: () => endpoints(one.address), svUnit: "global", adminProtos: protos, timeoutMs: options.timeoutMs ?? 2000 }),
    );
  } finally {
    await one.stop();
  }
}

test("errors keep the gRPC status in the message and Canton's error id from the message as the code", async () => {
  await withServer(failing(status.NOT_FOUND, "SYNCHRONIZER_ALIAS_NOT_FOUND(11,a1b2c3d4): no such alias"), (access) =>
    rejectsWith(
      admin(access).participant.synchronizers(),
      "not-found",
      "SYNCHRONIZER_ALIAS_NOT_FOUND",
      /ListConnectedSynchronizers on global's admin-api on 127\.0\.0\.1:\d+ answered NOT_FOUND \(5\)/,
    ),
  );
  await withServer(failing(status.FAILED_PRECONDITION, "SOME_REFUSAL(9,0): refused"), (access) =>
    rejectsWith(admin(access).participant.synchronizers(), "rejected", "SOME_REFUSAL"),
  );
  await withServer(failing(status.INVALID_ARGUMENT, "bad request"), (access) => rejectsWith(admin(access).participant.synchronizers(), "rejected", null));
  await withServer(failing(status.PERMISSION_DENIED, "denied"), (access) => rejectsWith(admin(access).participant.synchronizers(), "unauthorized", null));
  await withServer(failing(status.ALREADY_EXISTS, "exists"), (access) => rejectsWith(admin(access).participant.synchronizers(), "conflict", null));
  await withServer(failing(status.INTERNAL, "boom"), (access) => rejectsWith(admin(access).participant.synchronizers(), "protocol", null));
});

test("Canton's error id is read from the grpc-status-details-bin trailer first", async () => {
  const metadata = new Metadata();
  metadata.set("grpc-status-details-bin", statusDetails(status.NOT_FOUND, "no such alias", "FROM_ERROR_INFO_NOT_FOUND"));
  await withServer(failing(status.NOT_FOUND, "FROM_MESSAGE_NOT_FOUND(11,0): no such alias", metadata), (access) =>
    rejectsWith(admin(access).participant.synchronizers(), "not-found", "FROM_ERROR_INFO_NOT_FOUND"),
  );
});

test("a method the node does not have is a protocol error", async () => {
  await withServer({}, (access) => rejectsWith(admin(access).participant.status(), "protocol", null, /UNIMPLEMENTED \(12\)/));
});

test("no answer within the deadline is unreachable, code TIMEOUT", async () => {
  await withServer(
    { status: { ParticipantStatus: () => "hang" } },
    (access) => rejectsWith(admin(access).participant.status(), "unreachable", "TIMEOUT", /DEADLINE_EXCEEDED/),
    {
      timeoutMs: 200,
    },
  );
});

test("a node that is not listening is unreachable, with the system error as the code", async () => {
  const gone = await startAdminServer({}, protos);
  await gone.stop();
  const access = createNodeAccess({ endpoints: () => endpoints(gone.address), svUnit: "global", adminProtos: protos, timeoutMs: 2000 });
  await rejectsWith(admin(access).participant.status(), "unreachable", "ECONNREFUSED", /UNAVAILABLE \(14\)/);
});

test("cancelling rejects with the signal's reason, not a NodeError", async () => {
  const controller = new AbortController();
  const slow = await startAdminServer({ status: { ParticipantStatus: () => "hang" } }, protos);
  try {
    const access = createNodeAccess({
      endpoints: () => endpoints(slow.address),
      svUnit: "global",
      adminProtos: protos,
      signal: controller.signal,
      timeoutMs: 5000,
    });
    const pending = admin(access).participant.status();
    setTimeout(() => controller.abort(new Error("operation cancelled")), 50);
    await assert.rejects(pending, (error: unknown) => error instanceof Error && !(error instanceof NodeError) && error.message === "operation cancelled");
    await assert.rejects(admin(access).participant.status(), /operation cancelled/, "later calls fail at once");
  } finally {
    await slow.stop();
  }
});

test("a unit without the endpoint, or with one off loopback or over HTTP, is refused before any call", async () => {
  const calls = server.calls.length;
  const none = createNodeAccess({ endpoints: () => [], svUnit: "global", adminProtos: protos });
  await rejectsWith(admin(none).sequencer.topology.stores(), "unreachable", "NO_ENDPOINT", /publishes no sequencer-admin-api endpoint/);
  for (const endpoint of [
    { name: "admin-api", address: "10.0.0.5:20102", protocol: "grpc", auth: "none" },
    { name: "admin-api", address: "http://127.0.0.1:20102", protocol: "grpc", auth: "none" },
    { name: "admin-api", address: server.address, protocol: "http", auth: "none" },
  ] as const) {
    const access = createNodeAccess({ endpoints: () => [endpoint], svUnit: "global", adminProtos: protos });
    await rejectsWith(admin(access).participant.status(), "protocol", "BAD_ENDPOINT", /loopback/);
  }
  assert.equal(server.calls.length, calls);
});

test("without protos, or with a folder that has none, every call is unreachable with code NO_PROTOS", async () => {
  const without = createNodeAccess({ endpoints: () => endpoints(server.address), svUnit: "global" });
  await rejectsWith(admin(without).participant.status(), "unreachable", "NO_PROTOS", /pass adminProtos/);
  const empty = createNodeAccess({ endpoints: () => endpoints(server.address), svUnit: "global", adminProtos: "/nonexistent/protos" });
  await rejectsWith(admin(empty).participant.status(), "unreachable", "NO_PROTOS");
  let attempts = 0;
  const later = createNodeAccess({
    endpoints: () => endpoints(server.address),
    svUnit: "global",
    adminProtos: async () => {
      attempts++;
      if (attempts === 1) throw new Error("the canton image is not pulled yet");
      return protos;
    },
  });
  await rejectsWith(admin(later).participant.status(), "unreachable", "NO_PROTOS", /not pulled yet/);
  assert.equal((await admin(later).participant.status()).state, "running", "a failed load is tried again");
  assert.equal(attempts, 2);
});

// ---------------------------------------------------------------------------------------------
// Pieces

test("the status trailer reader returns null for anything it cannot read", () => {
  assert.equal(errorInfoReason(statusDetails(5, "m", "SOME_ID")), "SOME_ID");
  assert.equal(errorInfoReason(new Uint8Array([0x1a, 0x05, 0x01])), null);
  assert.equal(errorInfoReason(new Uint8Array([0xff])), null);
  assert.equal(errorInfoReason(new Uint8Array()), null);
});

test("times have microseconds and one width, so they sort as times", () => {
  assert.equal(microsToIso(0), "1970-01-01T00:00:00.000000Z");
  assert.equal(microsToIso(1_764_504_000_000_001), "2025-11-30T12:00:00.000001Z");
  assert.ok(microsToIso(1_000_000) < microsToIso(1_000_001));
});

test("a channel is shared by concurrent calls and closed once idle", async () => {
  const pool = channelPool({ idleMs: 20 });
  const one = pool.acquire("127.0.0.1:1");
  const two = pool.acquire("127.0.0.1:1");
  assert.equal(one, two);
  pool.release("127.0.0.1:1");
  pool.release("127.0.0.1:1");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.notEqual(pool.acquire("127.0.0.1:1"), one, "a new channel after the idle one closed");
  pool.close();
});

// ---------------------------------------------------------------------------------------------
// Traffic (milestone M5, phase T1)

test("synchronizer parameters: the traffic ones, the synchronizer from the store, base event cost 0 when unset", async () => {
  const topology = admin().sequencer.topology;
  const store = { kind: "synchronizer", synchronizerId: SYNC, physical: false } as const;
  const rows = await topology.transactions({ store, mapping: "synchronizer-parameters", filter: SYNC });
  assert.equal(lastRequest("ListSynchronizerParametersState").filterSynchronizerId, SYNC);
  assert.deepEqual(
    rows.map((row) => [row.key, row.content]),
    [
      [`${SYNC}::34-0`, { kind: "synchronizer-parameters", synchronizerId: `${SYNC}::34-0`, traffic: null }],
      [
        `${SYNC}::34-0`,
        {
          kind: "synchronizer-parameters",
          synchronizerId: `${SYNC}::34-0`,
          traffic: {
            maxBaseTrafficAmount: 400000,
            baseAccumulationSeconds: 1200,
            readVsWriteScalingFactor: 4,
            baseEventCost: 0,
            freeConfirmationResponses: true,
            enforceRateLimiting: true,
          },
        },
      ],
    ],
  );
});

test("traffic summaries: times sent to the microsecond, envelopes with their costs and view hashes, oldest first", async () => {
  const summaries = await admin().sequencer.trafficSummaries(["2026-12-02T10:00:02.250000Z", "2026-12-02T10:00:01.123456Z"]);
  const request = server.calls.filter((call) => call.service === "sequencerTraffic").at(-1)?.request;
  assert.deepEqual(request?.sequencingTimestamps, [ts("2026-12-02T10:00:02.250000Z"), ts("2026-12-02T10:00:01.123456Z")]);
  assert.deepEqual(summaries, [
    { sequencingTime: "2026-12-02T10:00:01.123456Z", totalCost: 146, envelopes: [{ cost: 146, viewHashes: [] }] },
    {
      sequencingTime: "2026-12-02T10:00:02.250000Z",
      totalCost: 6790,
      envelopes: [
        { cost: 1446, viewHashes: [] },
        { cost: 146, viewHashes: [] },
        { cost: 3014, viewHashes: ["1220a0a0"] },
        { cost: 2184, viewHashes: ["1220a1a1"] },
      ],
    },
  ]);
  const before = server.calls.length;
  assert.deepEqual(await admin().sequencer.trafficSummaries([]), []);
  assert.equal(server.calls.length, before, "no times, no call");
});

test("members' traffic: every member at the latest safe time, keyed by member id, a serial after a top-up, unlimited as the largest exact count", async () => {
  const members = await admin().sequencer.membersTraffic();
  const request = server.calls.filter((call) => call.service === "sequencerAdmin").at(-1)?.request;
  assert.deepEqual(request?.members, []);
  assert.equal(request?.relativeTimestamp, "RELATIVE_TIMESTAMP_LATEST_SAFE_UNSPECIFIED");
  assert.deepEqual(members, [
    {
      member: `MED::${MED}`,
      extraTrafficPurchased: 0,
      extraTrafficConsumed: 0,
      baseTrafficRemainder: 400000,
      lastConsumedCost: 0,
      at: "2025-12-02T10:00:02.250000Z",
      serial: 3,
    },
    {
      member: `PAR::${BANK_A}`,
      extraTrafficPurchased: 0,
      extraTrafficConsumed: 0,
      baseTrafficRemainder: 393210,
      lastConsumedCost: 6790,
      at: "2025-12-02T10:00:02.250000Z",
      serial: null,
    },
    {
      member: `PAR::${SV}`,
      extraTrafficPurchased: Number.MAX_SAFE_INTEGER,
      extraTrafficConsumed: 1200,
      baseTrafficRemainder: 400000,
      lastConsumedCost: 0,
      at: "2025-12-02T10:00:02.250000Z",
      serial: null,
    },
  ]);
});

test("verdicts: read until the stream's end marker, with views by id and their hashes in hex", async () => {
  const verdicts = await admin().mediator.verdicts({ after: null, limit: 10 });
  assert.deepEqual(
    verdicts.map((verdict) => [verdict.updateId, verdict.result, verdict.recordTime]),
    [
      ["1220beef01", "rejected", "2026-12-02T10:00:01.123456Z"],
      ["1220beef02", "accepted", "2026-12-02T10:00:02.250000Z"],
    ],
  );
  assert.deepEqual(verdicts[0]?.views, []);
  assert.deepEqual(verdicts[1], {
    updateId: "1220beef02",
    recordTime: "2026-12-02T10:00:02.250000Z",
    finalizationTime: "2026-12-02T10:00:02.600000Z",
    result: "accepted",
    submittingParticipant: BANK_A,
    submittingParties: [ALICE],
    mediatorGroup: 0,
    views: [
      { id: 0, hash: "1220a0a0", informees: [ALICE, CAROL], confirmingParties: [{ parties: [ALICE], threshold: 1 }], subViews: [1] },
      { id: 1, hash: "1220a1a1", informees: [CAROL], confirmingParties: [], subViews: [] },
    ],
    rootViews: [0],
  });
  // At the limit, nothing more is read.
  assert.deepEqual(
    (await admin().mediator.verdicts({ after: null, limit: 1 })).map((verdict) => verdict.updateId),
    ["1220beef01"],
  );
});

test("verdicts after a time: the time sent to the microsecond, and an open stream read until it is quiet", async () => {
  const started = Date.now();
  const verdicts = await admin().mediator.verdicts({ after: "2026-12-02T10:00:01.123456Z", limit: 10 });
  assert.deepEqual(
    verdicts.map((verdict) => verdict.updateId),
    ["1220beef02"],
  );
  assert.ok(Date.now() - started < 2000 + 1000, "returned once the stream was quiet, before the call's deadline");
  const request = server.calls.filter((call) => call.method === "Verdicts").at(-1)?.request;
  assert.deepEqual(request?.mostRecentlyReceivedRecordTime, ts("2026-12-02T10:00:01.123456Z"));
});

test("a time a request sends keeps every digit of its fraction", () => {
  assert.deepEqual(timestampToWire("2026-12-02T10:00:01.123456Z"), { seconds: "1796205601", nanos: 123456000 });
  assert.deepEqual(timestampToWire("2026-12-02T10:00:01Z"), { seconds: "1796205601", nanos: 0 });
  assert.deepEqual(timestampToWire("2026-12-02T10:00:01.000000001Z"), { seconds: "1796205601", nanos: 1 });
  assert.throws(() => timestampToWire("2026-12-02 10:00:01"), /not an RFC 3339 time/);
});
