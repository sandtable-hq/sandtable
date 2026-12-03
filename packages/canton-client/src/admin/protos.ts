// The Admin API's service definitions, loaded at run time from a folder of .proto files: the proto
// cache packages/runtime fills from the stack's canton image, or the committed test fixtures. Each
// top-level folder in it is an import root. The google/protobuf files the protos import are the
// ones the proto loader carries itself.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { load, type MethodDefinition, type PackageDefinition } from "@grpc/proto-loader";
import { NodeError } from "@sandtable/model";

// The services the adapters call, and the files that define them, relative to an import root.
export const ADMIN_SERVICES = {
  topology: {
    name: "com.digitalasset.canton.topology.admin.v30.TopologyManagerReadService",
    file: "com/digitalasset/canton/topology/admin/v30/topology_manager_read_service.proto",
  },
  // Proposes and signs topology transactions: hosting a party on several participants, and
  // decentralized namespaces (PLAN.md milestone B).
  topologyWrite: {
    name: "com.digitalasset.canton.topology.admin.v30.TopologyManagerWriteService",
    file: "com/digitalasset/canton/topology/admin/v30/topology_manager_write_service.proto",
  },
  connectivity: {
    name: "com.digitalasset.canton.admin.participant.v30.SynchronizerConnectivityService",
    file: "com/digitalasset/canton/admin/participant/v30/synchronizer_connectivity_service.proto",
  },
  status: {
    name: "com.digitalasset.canton.admin.participant.v30.ParticipantStatusService",
    file: "com/digitalasset/canton/admin/participant/v30/participant_status_service.proto",
  },
  traffic: {
    name: "com.digitalasset.canton.admin.participant.v30.TrafficControlService",
    file: "com/digitalasset/canton/admin/participant/v30/traffic_control_service.proto",
  },
  // The SV's sequencer: each event's traffic, and every member's (milestone M5, phase T1).
  sequencerTraffic: {
    name: "com.digitalasset.canton.sequencer.admin.v30.SequencerTrafficInspectionService",
    file: "com/digitalasset/canton/sequencer/admin/v30/sequencer_traffic_inspection_service.proto",
  },
  sequencerAdmin: {
    name: "com.digitalasset.canton.sequencer.admin.v30.SequencerAdministrationService",
    file: "com/digitalasset/canton/sequencer/admin/v30/sequencer_administration_service.proto",
  },
  // The SV's mediator: its verdicts, with each view's hash and informees (milestone M5, phase T1).
  mediatorInspection: {
    name: "com.digitalasset.canton.mediator.admin.v30.MediatorInspectionService",
    file: "com/digitalasset/canton/mediator/admin/v30/mediator_inspection_service.proto",
  },
} as const;

export type AdminService = keyof typeof ADMIN_SERVICES;

// A folder of protos, or a function that makes one ready and returns it, such as the runtime's
// ensureProtoFiles. A function is called the first time an Admin API call needs the protos, and
// again after it fails.
export type AdminProtoSource = string | (() => Promise<string>);

// How decoded messages look to the adapters: field names in lowerCamelCase, 64-bit integers as
// decimal strings, enums by name, bytes as Buffers, every field present (an unset message field is
// null, an unset proto3 `optional` field is absent), and each oneof's property naming the member
// that is set.
const LOADER_OPTIONS = { keepCase: false, longs: String, enums: String, defaults: true, arrays: true, objects: true, oneofs: true } as const;

export interface AdminDefinitions {
  dir: string;
  // Throws NodeError "protocol" when the protos do not define the method.
  method(service: AdminService, name: string): MethodDefinition<object, object>;
  // The same, for a method that answers with a stream of messages.
  streamMethod(service: AdminService, name: string): MethodDefinition<object, object>;
}

export async function importRoots(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => join(dir, entry.name))
    .sort();
}

export async function loadAdminDefinitions(dir: string): Promise<AdminDefinitions> {
  let definition: PackageDefinition;
  try {
    definition = await load(
      Object.values(ADMIN_SERVICES).map((service) => service.file),
      { ...LOADER_OPTIONS, includeDirs: await importRoots(dir) },
    );
  } catch (error) {
    throw new NodeError(
      "unreachable",
      `the Admin API protos in ${dir} could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      "NO_PROTOS",
    );
  }
  return {
    dir,
    method(service, name) {
      const found = definition[ADMIN_SERVICES[service].name];
      const method = found !== undefined && !("format" in found) ? found[name] : undefined;
      if (method === undefined || method.requestStream || method.responseStream)
        throw new NodeError("protocol", `the protos in ${dir} define no unary ${ADMIN_SERVICES[service].name}/${name}`, "BAD_PROTOS");
      return method as MethodDefinition<object, object>;
    },
    streamMethod(service, name) {
      const found = definition[ADMIN_SERVICES[service].name];
      const method = found !== undefined && !("format" in found) ? found[name] : undefined;
      if (method === undefined || method.requestStream || !method.responseStream)
        throw new NodeError("protocol", `the protos in ${dir} define no server-streaming ${ADMIN_SERVICES[service].name}/${name}`, "BAD_PROTOS");
      return method as MethodDefinition<object, object>;
    },
  };
}

// Loads the definitions once, on first use. A failed load is not kept, so the next call tries again:
// the cache may be filled by then. Without a source every call fails with NodeError "unreachable",
// code NO_PROTOS, which a reader reports as unknown.
export function definitionsLoader(source: AdminProtoSource | undefined): () => Promise<AdminDefinitions> {
  let loading: Promise<AdminDefinitions> | null = null;
  return () => {
    if (source === undefined)
      return Promise.reject(new NodeError("unreachable", "this node access has no Admin API protos: pass adminProtos to createNodeAccess", "NO_PROTOS"));
    if (loading === null) {
      loading = (async () => {
        let dir: string;
        try {
          dir = typeof source === "string" ? source : await source();
        } catch (error) {
          throw new NodeError("unreachable", `the Admin API protos are not ready: ${error instanceof Error ? error.message : String(error)}`, "NO_PROTOS");
        }
        return loadAdminDefinitions(dir);
      })();
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };
}
