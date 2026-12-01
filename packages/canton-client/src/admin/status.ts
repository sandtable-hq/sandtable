// ParticipantStatusService: the participant's own status report, with its version. Shapes are from
// participant_status_service.proto and health/v30/status_service.proto in the stack's protos.
//
// Not verified against a live node yet.

import type { AdminNodeStatus, ComponentHealth } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import { boolean, durationSeconds, enumName, list, message, object, oneof, optionalString, requiredMessage, string, type WireObject } from "./decode.ts";

const HEALTH: Readonly<Record<string, boolean | null>> = { HEALTH_HEALTHY: true, HEALTH_UNHEALTHY: false, HEALTH_UNSPECIFIED: null };
const COMPONENT: Readonly<Record<string, ComponentHealth>> = { ok: "ok", degraded: "degraded", failed: "failed", fatal: "fatal" };

function componentOf(value: unknown, where: string): AdminNodeStatus["components"][number] {
  const entry = object(value, where);
  const state = oneof(entry, "status", where);
  const data = state === null ? null : message(entry, state, where);
  return {
    name: string(entry, "name", where),
    health: state === null ? null : (COMPONENT[state] ?? null),
    description: data === null ? null : optionalString(data, "description", where),
  };
}

function running(status: WireObject, where: string): AdminNodeStatus {
  const common = requiredMessage(status, "commonStatus", where);
  return {
    state: "running",
    uid: optionalString(common, "uid", where),
    version: string(common, "version", where),
    active: boolean(status, "active", where, true),
    uptimeSeconds: durationSeconds(common, "uptime", where),
    synchronizers: list(status, "connectedSynchronizers", where).map((value) => {
      const entry = object(value, where);
      return { physicalSynchronizerId: string(entry, "physicalSynchronizerId", where), healthy: HEALTH[enumName(entry, "health", where)] ?? null };
    }),
    components: list(common, "components", where).map((value) => componentOf(value, where)),
  };
}

export function participantStatus(ctx: AdminContext): Promise<AdminNodeStatus> {
  return adminCall(
    ctx,
    "status",
    "ParticipantStatus",
    {},
    {
      decode: (response, where) => {
        const kind = oneof(response, "kind", where);
        if (kind === "status") return running(requiredMessage(response, "status", where), where);
        if (kind === "notInitialized") {
          const waiting = requiredMessage(response, "notInitialized", where);
          return {
            state: "not-initialized",
            uid: null,
            version: string(waiting, "version", where),
            active: boolean(waiting, "active", where, true),
            uptimeSeconds: null,
            synchronizers: [],
            components: [],
          };
        }
        throw protocolError(where, "a status that is neither running nor not initialized");
      },
    },
  );
}
