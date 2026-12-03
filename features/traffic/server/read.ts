// Reads from the SV's synchronizer nodes and the participants (PLAN.md section 17). Every failure is
// kept with its reason: what could not be read is unknown, never zero or absent.

import {
  NodeError,
  READER_USER,
  RouteError,
  type AdminApi,
  type MediatorVerdict,
  type MemberTraffic,
  type NetworkSnapshot,
  type ServerContext,
  type TopologyStoreRef,
  type UnitSnapshot,
} from "@sandtable/model";
import { protocolVersionOf, timeBefore, type TrafficParametersView } from "../shared/index.ts";

export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The sv unit, whose sequencer and mediator the traffic reads ask.
export function svOf(snapshot: NetworkSnapshot): UnitSnapshot | null {
  return snapshot.units.find((unit) => unit.kind === "sv" && unit.inSpec) ?? null;
}

// A participant's uid, "name::namespace", to its unit, from the participant ids the units report.
export function unitsByParticipant(snapshot: NetworkSnapshot): (uid: string) => string | null {
  const units = new Map<string, string>();
  for (const unit of snapshot.units) if (unit.participantId !== null) units.set(unit.participantId.replace(/^PAR::/, ""), unit.id);
  return (uid) => units.get(uid.replace(/^PAR::/, "")) ?? null;
}

export function adminOf(ctx: ServerContext, unit: string): AdminApi {
  if (ctx.nodes.admin === undefined) throw new NodeError("unreachable", "this daemon has no Admin API client", "NO_ADMIN_API");
  return ctx.nodes.admin(unit);
}

async function synchronizerStore(read: () => Promise<TopologyStoreRef[]>, what: string): Promise<TopologyStoreRef & { kind: "synchronizer" }> {
  const store = (await read()).find((candidate): candidate is TopologyStoreRef & { kind: "synchronizer" } => candidate.kind === "synchronizer");
  if (store === undefined) throw new NodeError("not-found", `${what} lists no synchronizer store`, "NO_SYNCHRONIZER_STORE");
  return store;
}

export async function readParameters(ctx: ServerContext, sv: string, now: () => Date): Promise<TrafficParametersView> {
  const readAt = now().toISOString();
  try {
    const sequencer = adminOf(ctx, sv).sequencer;
    const store = await synchronizerStore(() => sequencer.topology.stores(), `${sv}'s sequencer`);
    const rows = await sequencer.topology.transactions({ store, mapping: "synchronizer-parameters" });
    const latest = rows.filter((row) => row.validUntil === null && row.operation === "add-replace").at(-1);
    if (latest === undefined || latest.content.kind !== "synchronizer-parameters")
      return {
        synchronizerId: store.synchronizerId,
        protocolVersion: null,
        parameters: null,
        validFrom: null,
        readAt,
        unknown: "no synchronizer parameters are in effect",
      };
    return {
      synchronizerId: store.synchronizerId,
      protocolVersion: store.physical ? protocolVersionOf(store.synchronizerId) : null,
      parameters: latest.content.traffic,
      validFrom: latest.validFrom,
      readAt,
      unknown: null,
    };
  } catch (error) {
    return { synchronizerId: null, protocolVersion: null, parameters: null, validFrom: null, readAt, unknown: describe(error) };
  }
}

export async function readMembers(ctx: ServerContext, sv: string): Promise<MemberTraffic[]> {
  return adminOf(ctx, sv).sequencer.membersTraffic();
}

// The update's record time, from the first unit whose node returns it. A unit that could not be asked
// makes "not found" an unknown instead.
export async function findUpdate(
  ctx: ServerContext,
  snapshot: NetworkSnapshot,
  updateId: string,
  unit: string | undefined,
): Promise<{ unit: string; recordTime: string }> {
  const candidates =
    unit === undefined ? snapshot.units.filter((item) => item.participantId !== null && item.status === "running").map((item) => item.id) : [unit];
  if (unit !== undefined && !snapshot.units.some((item) => item.id === unit)) throw new RouteError("not-found", `There is no unit named ${unit}.`, { unit });
  const failed: string[] = [];
  for (const id of candidates) {
    try {
      const update = await ctx.nodes.ledger(id, { userId: READER_USER }).updateById(updateId, { kind: "any-party" });
      if (update !== null) return { unit: id, recordTime: update.header.recordTime };
    } catch (error) {
      if (error instanceof NodeError && error.code === "UPDATE_NOT_FOUND") continue;
      failed.push(`${id}: ${describe(error)}`);
    }
  }
  if (failed.length > 0)
    throw new RouteError("node-unreachable", `No unit that could be asked holds update ${updateId}, and some could not be asked: ${failed.join("; ")}`, {
      updateId,
    });
  throw new RouteError("not-found", `No ${unit === undefined ? "participant unit" : unit} holds update ${updateId}.`, { updateId });
}

// The mediator's verdict on the update: the first verdicts from just before its record time.
export async function readVerdict(ctx: ServerContext, sv: string, updateId: string, recordTime: string): Promise<MediatorVerdict | null> {
  const verdicts = await adminOf(ctx, sv).mediator.verdicts({ after: timeBefore(recordTime, 1), limit: 50 });
  return verdicts.find((verdict) => verdict.updateId === updateId) ?? null;
}

// The participants that host each party, from the SV participant's topology, read once per party.
export function hostingReader(ctx: ServerContext, sv: string): (party: string) => Promise<string[] | null> {
  const participant = adminOf(ctx, sv).participant;
  let store: Promise<TopologyStoreRef> | null = null;
  const cache = new Map<string, Promise<string[] | null>>();
  return (party) => {
    let found = cache.get(party);
    if (found === undefined) {
      found = (async () => {
        try {
          store ??= synchronizerStore(() => participant.topology.stores(), `${sv}'s participant`);
          const rows = await participant.topology.transactions({ store: await store, mapping: "party-to-participant", filter: party });
          const row = rows.filter((item) => item.validUntil === null && item.content.kind === "party-to-participant" && item.content.party === party).at(-1);
          return row?.content.kind === "party-to-participant" ? row.content.participants.map((host) => host.participant) : null;
        } catch {
          return null;
        }
      })();
      cache.set(party, found);
    }
    return found;
  };
}
