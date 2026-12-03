// The SV's sequencer, for traffic (milestone M5, phase T1; PLAN.md section 17). Shapes are from
// sequencer_traffic_inspection_service.proto, sequencer_administration_service.proto, and
// protocol/v30/traffic_control_parameters.proto in the stack's protos.
//
// GetTrafficSummaries gives each envelope's cost and the hashes of the views it carries, not its
// size or recipients. Each envelope's cost adds up to the event's, which for a transaction equals
// the submitter's paidTrafficCost (spike, F27).
//
// Not verified against a live node yet: the codes the sequencer answers for a time with no event
// and for one in the future (Canton's own test checks both are refused); that a member's key in
// TrafficControlState's map is the member id as topology writes it ("PAR::name::namespace").

import type { MemberTraffic, TrafficSummary } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import { hex, integer, list, object, requiredTimestamp, timestampToWire, type WireObject } from "./decode.ts";
import { trafficStateFields } from "./traffic.ts";

function bytesOf(value: unknown, where: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  throw protocolError(where, "a view hash that is not bytes");
}

export function trafficSummaries(ctx: AdminContext, sequencingTimes: readonly string[]): Promise<TrafficSummary[]> {
  if (sequencingTimes.length === 0) return Promise.resolve([]);
  return adminCall(
    ctx,
    "sequencerTraffic",
    "GetTrafficSummaries",
    { sequencingTimestamps: sequencingTimes.map(timestampToWire) },
    {
      decode: (response, where) =>
        list(response, "summary", where)
          .map((value): TrafficSummary => {
            const summary = object(value, where);
            return {
              sequencingTime: requiredTimestamp(summary, "sequencingTime", where),
              totalCost: integer(summary, "totalTrafficCost", where),
              envelopes: list(summary, "envelopes", where).map((item) => {
                const envelope = object(item, where);
                return {
                  cost: integer(envelope, "envelopeTrafficCost", where),
                  viewHashes: list(envelope, "viewHashes", where).map((hash) => hex(bytesOf(hash, where))),
                };
              }),
            };
          })
          // Oldest first. The time strings have one width, so they sort as times.
          .sort((a, b) => (a.sequencingTime < b.sequencingTime ? -1 : a.sequencingTime > b.sequencingTime ? 1 : 0)),
    },
  );
}

// At the latest time the sequencer can state safely, so every member's state is as of one time.
export function membersTraffic(ctx: AdminContext, members: readonly string[] = []): Promise<MemberTraffic[]> {
  return adminCall(
    ctx,
    "sequencerAdmin",
    "TrafficControlState",
    { members: [...members], relativeTimestamp: "RELATIVE_TIMESTAMP_LATEST_SAFE_UNSPECIFIED", includeOnboardingMembers: false },
    {
      decode: (response, where) => {
        const states: WireObject = response.trafficStates === undefined || response.trafficStates === null ? {} : object(response.trafficStates, where);
        return Object.entries(states)
          .map(([member, state]) => ({ member, ...trafficStateFields(object(state, `${where}: ${member}`), `${where}: ${member}`) }))
          .sort((a, b) => a.member.localeCompare(b.member));
      },
    },
  );
}
