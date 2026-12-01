// SynchronizerConnectivityService: the synchronizers a participant has registered and whether it is
// connected to each, and disconnecting from and reconnecting to one by alias. Disconnecting is "take
// a validator offline" (PLAN.md section 6.7). Shapes are from synchronizer_connectivity_service.proto
// and sequencer_connection.proto in the stack's protos.
//
// Not verified against a live node yet: every call here. In particular, whether the validator app
// reconnects a participant that was disconnected this way is open (PLAN.md 6.7, spike E13), and so
// is what DisconnectSynchronizer answers for an alias that is registered but not connected.

import type { SynchronizerConnection } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminCall, type AdminContext } from "./context.ts";
import { boolean, enumName, list, message, object, optionalString, string, strings, type WireObject } from "./decode.ts";

const STATUS: Readonly<Record<string, SynchronizerConnection["status"]>> = {
  STATUS_ACTIVE: "active",
  STATUS_INACTIVE: "inactive",
  STATUS_HARD_MIGRATING_SOURCE: "migrating",
  STATUS_HARD_MIGRATING_TARGET: "migrating",
  STATUS_LSU_SOURCE: "upgrading",
  STATUS_LSU_TARGET: "upgrading",
};

function sequencersOf(config: WireObject, where: string): string[] {
  const connections = message(config, "sequencerConnections", where);
  if (connections === null) return [];
  return list(connections, "sequencerConnections", where).flatMap((value) => {
    const grpc = message(object(value, where), "grpc", where);
    return grpc === null ? [] : strings(grpc, "connections", where);
  });
}

interface Connected {
  alias: string;
  synchronizerId: string | null;
  physicalSynchronizerId: string | null;
  healthy: boolean;
}

function listConnected(ctx: AdminContext): Promise<Connected[]> {
  return adminCall(
    ctx,
    "connectivity",
    "ListConnectedSynchronizers",
    {},
    {
      decode: (response, where) =>
        list(response, "connectedSynchronizers", where).map((value) => {
          const entry = object(value, where);
          return {
            alias: string(entry, "synchronizerAlias", where),
            synchronizerId: optionalString(entry, "synchronizerId", where),
            physicalSynchronizerId: optionalString(entry, "physicalSynchronizerId", where),
            healthy: boolean(entry, "healthy", where, false),
          };
        }),
    },
  );
}

function listRegistered(ctx: AdminContext): Promise<SynchronizerConnection[]> {
  return adminCall(
    ctx,
    "connectivity",
    "ListRegisteredSynchronizers",
    // Every registration, including inactive ones, so a synchronizer the participant left is listed.
    { allStatuses: true },
    {
      decode: (response, where) =>
        list(response, "results", where).map((value): SynchronizerConnection => {
          const entry = object(value, where);
          const config = message(entry, "config", where);
          if (config === null) throw protocolError(where, "a registered synchronizer without its configuration");
          const status = STATUS[enumName(entry, "status", where)] ?? "unknown";
          return {
            alias: string(config, "synchronizerAlias", where),
            synchronizerId: null,
            physicalSynchronizerId: optionalString(entry, "physicalSynchronizerId", where) ?? optionalString(config, "physicalSynchronizerId", where),
            connected: boolean(entry, "connected", where, false),
            healthy: null,
            manualConnect: boolean(config, "manualConnect", where, false),
            status,
            sequencers: sequencersOf(config, where),
          };
        }),
    },
  );
}

// Every registered synchronizer, with the ids and health of the connected ones. A connected one is
// matched to its registration by physical id, then by alias. One that is connected but not listed
// as registered is listed too.
export async function synchronizers(ctx: AdminContext): Promise<SynchronizerConnection[]> {
  const [registered, connected] = await Promise.all([listRegistered(ctx), listConnected(ctx)]);
  const unmatched = [...connected];
  const take = (predicate: (entry: Connected) => boolean): Connected | null => {
    const index = unmatched.findIndex(predicate);
    return index < 0 ? null : (unmatched.splice(index, 1)[0] ?? null);
  };
  const merged = registered.map((registration): SynchronizerConnection => {
    const live =
      (registration.physicalSynchronizerId === null ? null : take((entry) => entry.physicalSynchronizerId === registration.physicalSynchronizerId)) ??
      (registration.connected ? take((entry) => entry.alias === registration.alias) : null);
    if (live === null) return registration;
    return {
      ...registration,
      synchronizerId: live.synchronizerId,
      physicalSynchronizerId: live.physicalSynchronizerId ?? registration.physicalSynchronizerId,
      connected: true,
      healthy: live.healthy,
    };
  });
  for (const live of unmatched) {
    merged.push({
      alias: live.alias,
      synchronizerId: live.synchronizerId,
      physicalSynchronizerId: live.physicalSynchronizerId,
      connected: true,
      healthy: live.healthy,
      manualConnect: false,
      status: "unknown",
      sequencers: [],
    });
  }
  return merged;
}

export function disconnect(ctx: AdminContext, alias: string): Promise<void> {
  return adminCall(ctx, "connectivity", "DisconnectSynchronizer", { synchronizerAlias: alias }, { decode: () => undefined });
}

// Without retry: a synchronizer that does not answer gives false at once instead of a call that
// waits for it.
export function reconnect(ctx: AdminContext, alias: string): Promise<boolean> {
  return adminCall(
    ctx,
    "connectivity",
    "ReconnectSynchronizer",
    { synchronizerAlias: alias, retry: false },
    { decode: (response, where) => boolean(response, "connectedSuccessfully", where, false), timeoutMs: ctx.transport.longTimeoutMs },
  );
}
