// The topology transactions the milestone B experiments propose (PLAN.md section 18, E21 and E22),
// as Admin API request objects in @grpc/proto-loader's shape, and what the experiments compute from
// ids. No I/O: admin-wire.ts sends them.
//
// Shapes are from the pinned protos: topology_manager_write_service.proto (AuthorizeRequest) and
// protocol/v30/topology.proto (PartyToParticipant, DecentralizedNamespaceDefinition, the
// TopologyChangeOp and ParticipantPermission enums). The decentralized namespace id follows the
// algorithm docs.canton.network gives under "Decentralized namespace computation" on the party
// management page.

import { createHash } from "node:crypto";
import type { HostingPermission, TopologyStoreRef } from "@sandtable/model";
import { authorizeRequest, partyToParticipantWire } from "../../packages/canton-client/src/admin/topology-write.ts";

export interface Host {
  // The participant's uid, name::namespace, as topology names it.
  participant: string;
  permission: HostingPermission;
}

export interface Hosting {
  party: string;
  threshold: number;
  hosts: readonly Host[];
}

// A PartyToParticipant mapping, as packages/canton-client writes it. No host is being onboarded: the
// experiments host parties that have no contracts yet.
export function partyToParticipant(hosting: Hosting): object {
  return partyToParticipantWire(hosting);
}

export function decentralizedNamespaceDefinition(input: { namespace: string; threshold: number; owners: readonly string[] }): object {
  return {
    decentralizedNamespaceDefinition: { decentralizedNamespace: input.namespace, threshold: input.threshold, owners: [...input.owners].sort() },
  };
}

// An AuthorizeRequest that proposes a mapping on a store, signed with the keys the node picks, as
// packages/canton-client writes it. Not required to be fully authorized: a participant's proposal
// waits for the other signers' identical ones, as the docs' multi-hosting and decentralized party
// procedures do.
export function authorizeProposal(input: { mapping: object; serial: number; store: TopologyStoreRef; waitSeconds?: number }): object {
  return authorizeRequest(input);
}

// The id of the decentralized namespace its initial owners define: SHA-256 over the hash purpose 37
// and each owner namespace, sorted, as a length and its UTF-8 bytes, prefixed with 1220, Canton's
// multihash prefix for SHA-256.
export function decentralizedNamespaceOf(owners: readonly string[]): string {
  const hash = createHash("sha256");
  const int32 = (value: number): Buffer => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
  };
  hash.update(int32(37));
  for (const owner of [...owners].sort()) {
    const bytes = Buffer.from(owner, "utf8");
    hash.update(int32(bytes.length));
    hash.update(bytes);
  }
  return `1220${hash.digest("hex")}`;
}

// A participant id as the Ledger API's GET /v2/parties/participant-id answers it, possibly with
// the PAR:: member prefix, as the uid topology names it by: name::namespace.
export function participantUid(id: string): string {
  return id.startsWith("PAR::") ? id.slice("PAR::".length) : id;
}

// The namespace of a uid or party id: what follows its last "::".
export function namespaceOf(id: string): string {
  const at = id.lastIndexOf("::");
  if (at < 0) throw new Error(`"${id}" has no namespace`);
  return id.slice(at + 2);
}

// How a mapping read back from a node hosts the party, in a line for a finding.
export function hostingLine(
  mapping: { threshold: number; participants: readonly { participant: string; permission: string }[] },
  names: ReadonlyMap<string, string>,
): string {
  const hosts = mapping.participants.map((host) => `${names.get(host.participant) ?? host.participant} ${host.permission}`).join(", ");
  return `threshold ${mapping.threshold}: ${hosts}`;
}
