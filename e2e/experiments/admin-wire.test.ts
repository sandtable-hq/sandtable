// admin-wire against canton-client's in-process gRPC server, which loads the committed proto
// fixtures, so the requests the experiments send cross the real wire format. The answers are canned.
// The server decodes with oneofs named, so a received request also says which member of each oneof
// is set, such as mapping: "partyToParticipant".

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Metadata, status } from "@grpc/grpc-js";
import type { Endpoint } from "@sandtable/model";
import { startAdminServer, type AdminTestServer } from "../../packages/canton-client/src/admin/test-server.ts";
import { adminWire, type AdminWire } from "./admin-wire.ts";
import { authorizeProposal, decentralizedNamespaceDefinition, partyToParticipant } from "./topology-proposals.ts";

const SYNC = "global-domain::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49";
const STORE = { kind: "synchronizer", synchronizerId: SYNC, physical: false } as const;

let server: AdminTestServer;
let wire: AdminWire;

before(async () => {
  server = await startAdminServer({
    topologyWrite: {
      Authorize: (request) => {
        const proposal = request["proposal"] as { v30?: { partyToParticipant?: { threshold: number } } } | null;
        if (proposal?.v30?.partyToParticipant?.threshold === 3) {
          const metadata = new Metadata();
          return {
            error: {
              code: status.FAILED_PRECONDITION,
              details: "TOPOLOGY_CONFIRMING_THRESHOLD_CANNOT_BE_REACHED(9,1a2b3c4d): the threshold 3 cannot be reached",
              metadata,
            },
          };
        }
        return { transaction: { transaction: Buffer.from("tx"), signatures: [{}], proposal: true, multiTransactionSignatures: [] } };
      },
    },
    topology: {
      ListDecentralizedNamespaceDefinition: (request) => ({
        results:
          request["filterNamespace"] === "1220dd"
            ? [{ context: { serial: 1 }, item: { decentralizedNamespace: "1220dd", threshold: 2, owners: ["1220cc", "1220aa", "1220bb"] } }]
            : [],
      }),
    },
  });
  const endpoints = (): readonly Endpoint[] => [{ name: "admin-api", address: server.address, protocol: "grpc", auth: "none" } as Endpoint];
  wire = await adminWire(endpoints);
});

after(async () => {
  await server.stop();
});

test("authorize sends the proposal as the protos define it, and reads back a proposal with its signatures", async () => {
  const request = authorizeProposal({
    mapping: partyToParticipant({ party: "e21::1220aa", threshold: 1, hosts: [{ participant: "bank-a::1220aa", permission: "submission" }] }),
    serial: 2,
    store: STORE,
    waitSeconds: 5,
  });
  assert.deepEqual(await wire.authorize("bank-a", request), { ok: true, proposal: true, signatures: 1 });
  const received = server.calls.at(-1);
  assert.equal(received?.method, "Authorize");
  assert.deepEqual((received?.request["proposal"] as { v30: unknown } | undefined)?.v30, {
    mapping: "partyToParticipant",
    partyToParticipant: {
      party: "e21::1220aa",
      threshold: 1,
      participants: [{ participantUid: "bank-a::1220aa", permission: "PARTICIPANT_PERMISSION_SUBMISSION", onboarding: null }],
    },
  });
  assert.equal(received?.request["mustFullyAuthorize"], false);
});

test("a namespace definition crosses the wire too", async () => {
  const request = authorizeProposal({
    mapping: decentralizedNamespaceDefinition({ namespace: "1220dd", threshold: 2, owners: ["1220bb", "1220aa"] }),
    serial: 1,
    store: STORE,
  });
  assert.equal((await wire.authorize("bank-a", request)).ok, true);
  assert.deepEqual((server.calls.at(-1)?.request["proposal"] as { v30: unknown } | undefined)?.v30, {
    mapping: "decentralizedNamespaceDefinition",
    decentralizedNamespaceDefinition: { decentralizedNamespace: "1220dd", threshold: 2, owners: ["1220aa", "1220bb"] },
  });
});

test("a refusal is an answer, with Canton's error id", async () => {
  const request = authorizeProposal({
    mapping: partyToParticipant({ party: "e21::1220aa", threshold: 3, hosts: [{ participant: "bank-a::1220aa", permission: "submission" }] }),
    serial: 3,
    store: STORE,
  });
  const outcome = await wire.authorize("bank-a", request);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok ? null : outcome.code, "TOPOLOGY_CONFIRMING_THRESHOLD_CANNOT_BE_REACHED");
});

test("decentralized namespaces are listed by namespace, owners sorted", async () => {
  assert.deepEqual(await wire.decentralizedNamespaces("bank-a", STORE, "1220dd"), [
    { namespace: "1220dd", threshold: 2, owners: ["1220aa", "1220bb", "1220cc"], serial: 1 },
  ]);
  assert.deepEqual(await wire.decentralizedNamespaces("bank-a", STORE, "1220ee"), []);
  assert.deepEqual((server.calls.at(-1)?.request["baseQuery"] as { store: unknown } | undefined)?.store, {
    store: "synchronizer",
    synchronizer: { kind: "id", id: SYNC },
  });
});
