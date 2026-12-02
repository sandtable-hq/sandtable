// TopologyManagerWriteService: proposing topology transactions (PLAN.md milestone B). Shapes are from
// topology_manager_write_service.proto (AuthorizeRequest) and protocol/v30/topology.proto
// (PartyToParticipant and its enums) in the stack's protos.
//
// A proposal is signed with the keys the participant holds for it (signed_by left empty) and is not
// required to be fully authorized: a party's hosting takes effect once its owner and every new host
// have proposed the same mapping, as docs.canton.network's multi-hosting procedure does it. The
// caller probes the mapping in effect with the topology read API before and after.

import type { HostingPermission, HostingProposal, TopologyStoreRef } from "@sandtable/model";
import { adminCall, type AdminContext } from "./context.ts";
import { storeToWire } from "./topology.ts";

const PERMISSIONS: Readonly<Record<HostingPermission, string>> = {
  submission: "PARTICIPANT_PERMISSION_SUBMISSION",
  confirmation: "PARTICIPANT_PERMISSION_CONFIRMATION",
  observation: "PARTICIPANT_PERMISSION_OBSERVATION",
};

// A v30 PartyToParticipant mapping. No host is onboarding: hosting is declared before the party has
// contracts.
export function partyToParticipantWire(input: {
  party: string;
  threshold: number;
  hosts: readonly { participant: string; permission: HostingPermission }[];
}): object {
  return {
    partyToParticipant: {
      party: input.party,
      threshold: input.threshold,
      participants: input.hosts.map((host) => ({ participantUid: host.participant, permission: PERMISSIONS[host.permission], onboarding: null })),
    },
  };
}

// An AuthorizeRequest that adds or replaces a mapping on a store.
export function authorizeRequest(input: { mapping: object; serial: number; store: TopologyStoreRef; waitSeconds?: number }): object {
  return {
    proposal: { change: "TOPOLOGY_CHANGE_OP_ADD_REPLACE", serial: input.serial, v30: input.mapping },
    mustFullyAuthorize: false,
    forceChanges: [],
    signedBy: [],
    store: storeToWire(input.store),
    ...(input.waitSeconds === undefined ? {} : { waitToBecomeEffective: { seconds: String(input.waitSeconds), nanos: 0 } }),
  };
}

export function proposeHosting(ctx: AdminContext, proposal: HostingProposal): Promise<void> {
  const request = authorizeRequest({
    mapping: partyToParticipantWire({ party: proposal.party, threshold: proposal.threshold, hosts: proposal.hosts }),
    serial: proposal.serial,
    store: proposal.store,
  });
  return adminCall(ctx, "topologyWrite", "Authorize", request, { decode: () => undefined });
}
