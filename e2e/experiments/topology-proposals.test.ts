import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authorizeProposal,
  decentralizedNamespaceDefinition,
  decentralizedNamespaceOf,
  hostingLine,
  namespaceOf,
  participantUid,
  partyToParticipant,
} from "./topology-proposals.ts";

const SYNC = "global-domain::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49";

test("the decentralized namespace id matches the docs' Python, whatever order the owners come in", () => {
  // Computed with compute_decentralized_namespace from docs.canton.network's party management page.
  const owners = [
    "1220bbbb000000000000000000000000000000000000000000000000000000000000",
    "1220aaaa000000000000000000000000000000000000000000000000000000000000",
    "1220cccc000000000000000000000000000000000000000000000000000000000000",
  ];
  assert.equal(decentralizedNamespaceOf(owners), "12209bd623d72b3ccfe7bef147b58d063c027dbbe5b3166563d774c1f562e6b72ba2");
  assert.equal(decentralizedNamespaceOf([...owners].reverse()), decentralizedNamespaceOf(owners));
  assert.equal(decentralizedNamespaceOf(["1220ff"]), "1220d418ebb4ab61b552d87e85483191588890ca7ba3ff31ae8026ecb6244ff3d9e6");
});

test("a hosting proposal names each host's permission, with no host onboarding", () => {
  const request = authorizeProposal({
    mapping: partyToParticipant({
      party: "e21::1220aa",
      threshold: 1,
      hosts: [
        { participant: "bank-a::1220aa", permission: "submission" },
        { participant: "bank-b::1220bb", permission: "confirmation" },
        { participant: "sv::1220cc", permission: "observation" },
      ],
    }),
    serial: 2,
    store: { kind: "synchronizer", synchronizerId: SYNC, physical: false },
    waitSeconds: 30,
  });
  assert.deepEqual(request, {
    proposal: {
      change: "TOPOLOGY_CHANGE_OP_ADD_REPLACE",
      serial: 2,
      v30: {
        partyToParticipant: {
          party: "e21::1220aa",
          threshold: 1,
          participants: [
            { participantUid: "bank-a::1220aa", permission: "PARTICIPANT_PERMISSION_SUBMISSION", onboarding: null },
            { participantUid: "bank-b::1220bb", permission: "PARTICIPANT_PERMISSION_CONFIRMATION", onboarding: null },
            { participantUid: "sv::1220cc", permission: "PARTICIPANT_PERMISSION_OBSERVATION", onboarding: null },
          ],
        },
      },
    },
    mustFullyAuthorize: false,
    forceChanges: [],
    signedBy: [],
    store: { synchronizer: { id: SYNC } },
    waitToBecomeEffective: { seconds: "30", nanos: 0 },
  });
});

test("a namespace definition lists its owners sorted, so every owner proposes the same transaction", () => {
  assert.deepEqual(decentralizedNamespaceDefinition({ namespace: "1220dd", threshold: 2, owners: ["1220cc", "1220aa", "1220bb"] }), {
    decentralizedNamespaceDefinition: { decentralizedNamespace: "1220dd", threshold: 2, owners: ["1220aa", "1220bb", "1220cc"] },
  });
});

test("ids: the participant uid drops the member prefix, and a namespace is what follows the last ::", () => {
  assert.equal(participantUid("PAR::bank-a::1220aa"), "bank-a::1220aa");
  assert.equal(participantUid("bank-a::1220aa"), "bank-a::1220aa");
  assert.equal(namespaceOf("bank-a::1220aa"), "1220aa");
  assert.equal(namespaceOf("e22-x::1220dd"), "1220dd");
  assert.throws(() => namespaceOf("no-namespace"), /has no namespace/);
});

test("a hosting line names hosts by unit where known", () => {
  const names = new Map([["bank-a::1220aa", "bank-a"]]);
  assert.equal(
    hostingLine(
      {
        threshold: 2,
        participants: [
          { participant: "bank-a::1220aa", permission: "confirmation" },
          { participant: "other::1220ee", permission: "observation" },
        ],
      },
      names,
    ),
    "threshold 2: bank-a confirmation, other::1220ee observation",
  );
});
