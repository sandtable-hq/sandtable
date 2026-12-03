// TrafficControlService: the participant's own traffic state on one synchronizer, for M5 (PLAN.md
// section 17). Shapes are from traffic_control_service.proto in the stack's protos.
//
// Not verified against a live node yet. `timestamp` is an int64 the proto describes only as the time
// the state is valid at; it is read as microseconds since the epoch, which is how Canton writes its
// timestamps as integers elsewhere, and needs checking against a node.

import type { TrafficState } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import { integer, microsToIso, requiredMessage, type WireObject } from "./decode.ts";

export function trafficState(ctx: AdminContext, synchronizerId: string): Promise<TrafficState> {
  return adminCall(
    ctx,
    "traffic",
    "TrafficControlState",
    { synchronizerId },
    { decode: (response, where) => ({ synchronizerId, ...trafficStateFields(requiredMessage(response, "trafficState", where), where) }) },
  );
}

// A traffic counter. Splice gives the SV's participant and mediator unlimited extra traffic, which
// the sequencer reports as a count past what a number holds exactly (experiment E23, spike F32): it
// reads as Number.MAX_SAFE_INTEGER, the largest count that is exact.
function counter(state: WireObject, key: string, where: string): number {
  const value = state[key];
  if (typeof value === "string" && /^\d+$/.test(value) && !Number.isSafeInteger(Number(value))) return Number.MAX_SAFE_INTEGER;
  return integer(state, key, where);
}

// A protocol v30 TrafficState, which the participant's own service and the sequencer's member list
// both answer with.
export function trafficStateFields(state: WireObject, where: string): Omit<TrafficState, "synchronizerId"> {
  const micros = integer(state, "timestamp", where);
  let at: string;
  try {
    at = microsToIso(micros);
  } catch {
    throw protocolError(where, `timestamp ${micros} is not a time`);
  }
  return {
    extraTrafficPurchased: counter(state, "extraTrafficPurchased", where),
    extraTrafficConsumed: counter(state, "extraTrafficConsumed", where),
    baseTrafficRemainder: counter(state, "baseTrafficRemainder", where),
    lastConsumedCost: counter(state, "lastConsumedCost", where),
    at,
    // proto3 `optional`: absent before any top-up.
    serial: state.serial === undefined || state.serial === null ? null : integer(state, "serial", where),
  };
}
