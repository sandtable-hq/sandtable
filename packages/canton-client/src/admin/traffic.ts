// TrafficControlService: the participant's own traffic state on one synchronizer, for M5 (PLAN.md
// section 17). Shapes are from traffic_control_service.proto in the stack's protos.
//
// Not verified against a live node yet. `timestamp` is an int64 the proto describes only as the time
// the state is valid at; it is read as microseconds since the epoch, which is how Canton writes its
// timestamps as integers elsewhere, and needs checking against a node.

import type { TrafficState } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import { integer, microsToIso, requiredMessage } from "./decode.ts";

export function trafficState(ctx: AdminContext, synchronizerId: string): Promise<TrafficState> {
  return adminCall(
    ctx,
    "traffic",
    "TrafficControlState",
    { synchronizerId },
    {
      decode: (response, where) => {
        const state = requiredMessage(response, "trafficState", where);
        const micros = integer(state, "timestamp", where);
        let at: string;
        try {
          at = microsToIso(micros);
        } catch {
          throw protocolError(where, `timestamp ${micros} is not a time`);
        }
        return {
          synchronizerId,
          extraTrafficPurchased: integer(state, "extraTrafficPurchased", where),
          extraTrafficConsumed: integer(state, "extraTrafficConsumed", where),
          baseTrafficRemainder: integer(state, "baseTrafficRemainder", where),
          lastConsumedCost: integer(state, "lastConsumedCost", where),
          at,
          // proto3 `optional`: absent before any top-up.
          serial: state.serial === undefined || state.serial === null ? null : integer(state, "serial", where),
        };
      },
    },
  );
}
