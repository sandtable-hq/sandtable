// AdminApi, assembled from the service files in this folder: the unit's participant, and the sv
// unit's sequencer and mediator, with their traffic reads. Each node is found by its endpoint name on every call, so a unit
// that does not publish one fails with NodeError "unreachable", code NO_ENDPOINT, when that node is
// asked, not when the AdminApi is built.

import { ENDPOINT_NAMES, type AdminApi } from "@sandtable/model";
import type { EndpointsOf } from "../endpoints.ts";
import { disconnect, reconnect, synchronizers } from "./connectivity.ts";
import { adminContext } from "./context.ts";
import { verdicts } from "./mediator.ts";
import { membersTraffic, trafficSummaries } from "./sequencer.ts";
import { participantStatus } from "./status.ts";
import { topologyReadApi } from "./topology.ts";
import { proposeHosting } from "./topology-write.ts";
import { trafficState } from "./traffic.ts";
import type { GrpcTransport } from "./transport.ts";

export function adminApi(input: { unit: string; endpoints: EndpointsOf; transport: GrpcTransport }): AdminApi {
  const { unit, endpoints, transport } = input;
  const participant = adminContext({ unit, endpoint: ENDPOINT_NAMES.adminApi, endpoints, transport });
  const sequencer = adminContext({ unit, endpoint: ENDPOINT_NAMES.sequencerAdminApi, endpoints, transport });
  const mediator = adminContext({ unit, endpoint: ENDPOINT_NAMES.mediatorAdminApi, endpoints, transport });
  return {
    participant: {
      topology: topologyReadApi(participant),
      status: () => participantStatus(participant),
      synchronizers: () => synchronizers(participant),
      disconnect: (alias) => disconnect(participant, alias),
      reconnect: (alias) => reconnect(participant, alias),
      traffic: (synchronizerId) => trafficState(participant, synchronizerId),
      proposeHosting: (proposal) => proposeHosting(participant, proposal),
    },
    sequencer: {
      topology: topologyReadApi(sequencer),
      trafficSummaries: (times) => trafficSummaries(sequencer, times),
      membersTraffic: (members) => membersTraffic(sequencer, members),
    },
    mediator: {
      topology: topologyReadApi(mediator),
      verdicts: (query) => verdicts(mediator, query),
    },
  };
}
