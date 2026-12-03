// TopologyManagerReadService: the stores a node has, and the topology transactions of one mapping
// kind in one store. Every node's Admin API serves it: a participant's, and the SV's sequencer's and
// mediator's. Shapes are from topology_manager_read_service.proto, protocol/v30/topology.proto, and
// protocol/v31/topology.proto in the stack's protos.
//
// Not verified against a live node yet:
// - that a range with neither bound set returns the whole history of a store, and that the
//   unspecified operation filters nothing (both read from the protos' comments and field shapes);
// - whether ListAvailableStores names the authorized store (it is added here either way) and whether
//   it names synchronizer stores by logical or by physical id (both are handled);
// - which party-to-participant item a node sends to a client that sends no client_version (both v30
//   and v31 are handled);
// - whether `sequenced` is set for transactions in an authorized store.

import {
  type HostingPermission,
  type HostingState,
  type NamespaceRestriction,
  type TopologyKey,
  type TopologyMappingContent,
  type TopologyMappingKind,
  type TopologyQuery,
  type TopologyReadApi,
  type TopologyStoreRef,
  type TopologyTransaction,
  type TrafficParameters,
} from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import {
  boolean,
  bytes,
  durationSeconds,
  enumName,
  enumNames,
  enumWord,
  hex,
  integer,
  list,
  message,
  object,
  oneof,
  requiredMessage,
  requiredTimestamp,
  sha256Hex,
  string,
  strings,
  timestamp,
  type WireObject,
} from "./decode.ts";

// Per mapping kind: the list method, the request field it filters by, and how its item is read.
interface Listing {
  method: string;
  filterField: string;
  // Reads the mapping message of one result. `version` is the proto version of the item, such as
  // "v30", for the lists whose results carry one member per version.
  read(item: WireObject, where: string, version: string, store: TopologyStoreRef): { key: string; content: TopologyMappingContent };
}

// Results of most lists carry the mapping in `item`. Some wrap it in a oneof named `item` with one
// member per proto version, such as `v30`: the loader then names the member in `item` and puts the
// message under the member's name.
function itemOf(result: WireObject, where: string): { item: WireObject; version: string } {
  const member = result.item;
  if (typeof member === "string") return { item: requiredMessage(result, member, where), version: member };
  return { item: requiredMessage(result, "item", where), version: "v30" };
}

const keyOf = (...parts: (string | number)[]): string => parts.join(" / ");

function topologyKey(key: WireObject, purpose: TopologyKey["purpose"], where: string): TopologyKey {
  return {
    purpose,
    digest: sha256Hex(bytes(key, "publicKey", where)),
    usage: purpose === "signing" ? enumNames(key, "usage", where).map((usage) => enumWord(usage, "SIGNING_KEY_USAGE_", where)) : [],
  };
}

function restrictionOf(item: WireObject, where: string): NamespaceRestriction {
  switch (oneof(item, "restriction", where)) {
    case "canSignAllMappings":
      return { kind: "all" };
    case "canSignAllButNamespaceDelegations":
      return { kind: "all-but-namespace-delegations" };
    case "canSignSpecificMapings": {
      const specific = requiredMessage(item, "canSignSpecificMapings", where);
      const prefix = "TOPOLOGY_MAPPING_CODE_";
      return { kind: "only", mappings: enumNames(specific, "mappings", where).map((code) => (code.startsWith(prefix) ? code.slice(prefix.length) : code)) };
    }
    case null:
      // Older transactions carry only the deprecated flag (topology.proto's comment on restriction).
      return boolean(item, "isRootDelegation", where, false) ? { kind: "all" } : { kind: "all-but-namespace-delegations" };
    default:
      throw protocolError(where, "unknown namespace delegation restriction");
  }
}

const PERMISSION = "PARTICIPANT_PERMISSION_";

function permissionOf(entry: WireObject, where: string): HostingPermission {
  const word = enumWord(enumName(entry, "permission", where), PERMISSION, where);
  if (word !== "submission" && word !== "confirmation" && word !== "observation") throw protocolError(where, `unknown permission ${word}`);
  return word;
}

function hostingStateOf(entry: WireObject, version: string, where: string): HostingState {
  // v30 has only an onboarding flag: a message that is present while the party is being onboarded.
  if (version === "v30") return message(entry, "onboarding", where) === null ? "active" : "onboarding";
  const word = enumWord(enumName(entry, "state", where), "HOSTING_STATE_", where);
  if (word !== "nominated" && word !== "freezing" && word !== "onboarding" && word !== "active") throw protocolError(where, `unknown hosting state ${word}`);
  return word;
}

function packagesOf(item: WireObject, where: string): { packageId: string; validFrom: string | null; validUntil: string | null }[] {
  // A package in the deprecated package_ids list has unbounded validity.
  const unbounded = strings(item, "packageIds", where).map((packageId) => ({ packageId, validFrom: null, validUntil: null }));
  const bounded = list(item, "packages", where).map((value) => {
    const entry = object(value, where);
    return {
      packageId: string(entry, "packageId", where),
      validFrom: timestamp(entry, "validFromInclusive", where),
      validUntil: timestamp(entry, "validUntilExclusive", where),
    };
  });
  return [...unbounded, ...bounded];
}

// protocol/v30/traffic_control_parameters.proto. `base_event_cost` is a proto3 optional: absent is 0.
function trafficParametersOf(traffic: WireObject, where: string): TrafficParameters {
  return {
    maxBaseTrafficAmount: integer(traffic, "maxBaseTrafficAmount", where),
    baseAccumulationSeconds: durationSeconds(traffic, "maxBaseTrafficAccumulationDuration", where) ?? 0,
    readVsWriteScalingFactor: integer(traffic, "readVsWriteScalingFactor", where),
    baseEventCost: traffic.baseEventCost === undefined || traffic.baseEventCost === null ? 0 : integer(traffic, "baseEventCost", where),
    freeConfirmationResponses: boolean(traffic, "freeConfirmationResponses", where, false),
    enforceRateLimiting: boolean(traffic, "enforceRateLimiting", where, false),
  };
}

const LISTINGS: Record<TopologyMappingKind, Listing> = {
  "namespace-delegation": {
    method: "ListNamespaceDelegation",
    filterField: "filterNamespace",
    read(item, where) {
      const namespace = string(item, "namespace", where);
      const target = topologyKey(requiredMessage(item, "targetKey", where), "signing", where);
      return { key: keyOf(namespace, target.digest), content: { kind: "namespace-delegation", namespace, target, restriction: restrictionOf(item, where) } };
    },
  },
  "owner-to-key": {
    method: "ListOwnerToKeyMapping",
    filterField: "filterKeyOwnerUid",
    read(item, where) {
      const member = string(item, "member", where);
      const keys = list(item, "publicKeys", where).map((value) => {
        const key = object(value, where);
        const kind = oneof(key, "key", where);
        if (kind === "signingPublicKey") return topologyKey(requiredMessage(key, kind, where), "signing", where);
        if (kind === "encryptionPublicKey") return topologyKey(requiredMessage(key, kind, where), "encryption", where);
        throw protocolError(where, "a public key that is neither a signing nor an encryption key");
      });
      return { key: member, content: { kind: "owner-to-key", member, keys } };
    },
  },
  "synchronizer-trust-certificate": {
    method: "ListSynchronizerTrustCertificate",
    filterField: "filterUid",
    read(item, where) {
      const participant = string(item, "participantUid", where);
      const synchronizerId = string(item, "synchronizerId", where);
      const featureFlags = enumNames(item, "featureFlags", where).map((flag) => enumWord(flag, "PARTICIPANT_FEATURE_FLAG_", where));
      return { key: keyOf(participant, synchronizerId), content: { kind: "synchronizer-trust-certificate", participant, synchronizerId, featureFlags } };
    },
  },
  "vetted-packages": {
    method: "ListVettedPackages",
    filterField: "filterParticipant",
    read(item, where) {
      const participant = string(item, "participantUid", where);
      return { key: participant, content: { kind: "vetted-packages", participant, packages: packagesOf(item, where) } };
    },
  },
  "party-to-participant": {
    method: "ListPartyToParticipant",
    filterField: "filterParty",
    read(item, where, version) {
      const party = string(item, "party", where);
      const participants = list(item, "participants", where).map((value) => {
        const entry = object(value, where);
        return { participant: string(entry, "participantUid", where), permission: permissionOf(entry, where), state: hostingStateOf(entry, version, where) };
      });
      return { key: party, content: { kind: "party-to-participant", party, threshold: integer(item, "threshold", where), participants } };
    },
  },
  "mediator-state": {
    method: "ListMediatorSynchronizerState",
    filterField: "filterSynchronizerId",
    read(item, where) {
      const synchronizerId = string(item, "synchronizerId", where);
      const group = integer(item, "group", where);
      return {
        key: keyOf(synchronizerId, group),
        content: {
          kind: "mediator-state",
          synchronizerId,
          group,
          threshold: integer(item, "threshold", where),
          active: strings(item, "active", where),
          observers: strings(item, "observers", where),
        },
      };
    },
  },
  "synchronizer-parameters": {
    method: "ListSynchronizerParametersState",
    filterField: "filterSynchronizerId",
    // The item is the parameters alone, so the synchronizer is the store's.
    read(item, where, _version, store) {
      const synchronizerId = store.kind === "synchronizer" ? store.synchronizerId : "";
      const traffic = message(item, "trafficControl", where);
      return {
        key: synchronizerId,
        content: { kind: "synchronizer-parameters", synchronizerId, traffic: traffic === null ? null : trafficParametersOf(traffic, where) },
      };
    },
  },
  "sequencer-state": {
    method: "ListSequencerSynchronizerState",
    filterField: "filterSynchronizerId",
    read(item, where) {
      const synchronizerId = string(item, "synchronizerId", where);
      return {
        key: synchronizerId,
        content: {
          kind: "sequencer-state",
          synchronizerId,
          threshold: integer(item, "threshold", where),
          active: strings(item, "active", where),
          observers: strings(item, "observers", where),
        },
      };
    },
  },
};

// ---------------------------------------------------------------------------------------------
// Stores

export function storeToWire(store: TopologyStoreRef): object {
  switch (store.kind) {
    case "authorized":
      return { authorized: {} };
    case "synchronizer":
      return { synchronizer: store.physical ? { physicalId: store.synchronizerId } : { id: store.synchronizerId } };
    case "temporary":
      return { temporary: { name: store.name } };
  }
}

export function storeFromWire(value: WireObject, where: string): TopologyStoreRef {
  switch (oneof(value, "store", where)) {
    case "authorized":
      return { kind: "authorized" };
    case "synchronizer": {
      const synchronizer = requiredMessage(value, "synchronizer", where);
      const kind = oneof(synchronizer, "kind", where);
      if (kind === "id") return { kind: "synchronizer", synchronizerId: string(synchronizer, "id", where), physical: false };
      if (kind === "physicalId") return { kind: "synchronizer", synchronizerId: string(synchronizer, "physicalId", where), physical: true };
      throw protocolError(where, "a synchronizer store without an id");
    }
    case "temporary":
      return { kind: "temporary", name: string(requiredMessage(value, "temporary", where), "name", where) };
    default:
      throw protocolError(where, "a store id that names no store");
  }
}

// ListAvailableStores. The authorized store comes first, whether or not the node lists it: every
// node has one.
export function stores(ctx: AdminContext): Promise<TopologyStoreRef[]> {
  return adminCall(
    ctx,
    "topology",
    "ListAvailableStores",
    {},
    {
      decode: (response, where) => {
        const listed = list(response, "storeIds", where).map((value) => storeFromWire(object(value, where), where));
        return [{ kind: "authorized" } as const, ...listed.filter((store) => store.kind !== "authorized")];
      },
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Transactions

export function transactionsRequest(query: TopologyQuery): object {
  const listing = LISTINGS[query.mapping];
  return {
    baseQuery: {
      store: storeToWire(query.store),
      proposals: query.proposals ?? false,
      // Unspecified: both additions and removals.
      operation: "TOPOLOGY_CHANGE_OP_UNSPECIFIED",
      // A range with neither bound is the whole history.
      ...((query.time ?? "head") === "history" ? { range: {} } : { headState: {} }),
      filterSignedKey: "",
    },
    [listing.filterField]: query.filter ?? "",
  };
}

function operationOf(context: WireObject, where: string): TopologyTransaction["operation"] {
  const word = enumWord(enumName(context, "operation", where), "TOPOLOGY_CHANGE_OP_", where);
  if (word !== "add-replace" && word !== "remove") throw protocolError(where, `unknown operation ${word}`);
  return word;
}

export function transactions(ctx: AdminContext, query: TopologyQuery): Promise<TopologyTransaction[]> {
  const listing = LISTINGS[query.mapping];
  return adminCall(ctx, "topology", listing.method, transactionsRequest(query), {
    decode: (response, where) => {
      const rows = list(response, "results", where).map((value): TopologyTransaction => {
        const result = object(value, where);
        const context = requiredMessage(result, "context", where);
        const { item, version } = itemOf(result, where);
        const wireStore = message(context, "store", where);
        const store = wireStore === null ? query.store : storeFromWire(wireStore, where);
        const { key, content } = listing.read(item, where, version, store);
        return {
          store,
          mapping: query.mapping,
          key,
          serial: integer(context, "serial", where),
          operation: operationOf(context, where),
          proposal: query.proposals ?? false,
          sequenced: timestamp(context, "sequenced", where),
          validFrom: requiredTimestamp(context, "validFrom", where),
          validUntil: timestamp(context, "validUntil", where),
          hash: hex(bytes(context, "transactionHash", where)),
          signedBy: strings(context, "signedByFingerprints", where),
          content,
        };
      });
      // Oldest first. The time strings have one width, so they sort as times.
      return rows.sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : a.serial - b.serial));
    },
  });
}

export function topologyReadApi(ctx: AdminContext): TopologyReadApi {
  return {
    stores: () => stores(ctx),
    transactions: (query) => transactions(ctx, query),
  };
}
