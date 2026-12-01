// Reads what the M3 views need through the Admin API of every running node: each unit's participant,
// and the sv unit's sequencer and mediator. For each node it lists the stores, then every mapping
// kind's whole history in each store. Every call is bounded by a timeout, and a call that fails is
// recorded with why, so the views show unknown instead of absent.

import {
  TOPOLOGY_MAPPING_KINDS,
  type AdminApi,
  type NetworkSnapshot,
  type ServerContext,
  type TopologyMappingKind,
  type TopologyReadApi,
  type TopologyStoreRef,
  type TopologyTransaction,
  type UnitSnapshot,
} from "@sandtable/model";
import type { AdminNode, ReadOutcome } from "../shared/index.ts";
import { attempt, hasParticipant, outcomeOf, type Result } from "./read.ts";

export interface ReaderReading {
  id: string;
  unit: string;
  node: AdminNode;
  status: UnitSnapshot["status"];
  stores: Result<TopologyStoreRef[]>;
}

export interface ListReading {
  reader: string;
  store: TopologyStoreRef;
  mapping: TopologyMappingKind;
  result: Result<TopologyTransaction[]>;
}

export interface AdminReading {
  readAt: string;
  network: NetworkSnapshot;
  readers: ReaderReading[];
  lists: ListReading[];
}

export interface AdminReadOptions {
  callTimeoutMs: number;
  // Calls in flight at once, across every node.
  concurrency: number;
  now: () => number;
}

const NOT_UP: ReadonlySet<string> = new Set(["absent", "creating", "removing", "stopped", "departed"]);

// The nodes to read, in network order: each unit's participant, then for the sv unit its sequencer
// and mediator.
export function adminReaders(network: NetworkSnapshot): { id: string; unit: UnitSnapshot; node: AdminNode }[] {
  return network.units.filter(hasParticipant).flatMap((unit) => {
    const nodes: AdminNode[] = unit.kind === "sv" ? ["participant", "sequencer", "mediator"] : ["participant"];
    return nodes.map((node) => ({ id: `${unit.id}/${node}`, unit, node }));
  });
}

function topologyOf(admin: AdminApi, node: AdminNode): TopologyReadApi {
  return node === "participant" ? admin.participant.topology : node === "sequencer" ? admin.sequencer.topology : admin.mediator.topology;
}

// Runs tasks with at most `limit` at once, keeping their order in the result.
async function limited<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker));
  return results;
}

export async function readAdminTopology(ctx: ServerContext, options: AdminReadOptions): Promise<AdminReading> {
  const network = await ctx.network.snapshot();
  const access = ctx.nodes.admin?.bind(ctx.nodes);
  const unavailable: ReadOutcome = { state: "failed", detail: "this daemon's node access has no Admin API" };

  const readers = await limited(
    adminReaders(network).map(({ id, unit, node }) => async (): Promise<ReaderReading> => {
      const base = { id, unit: unit.id, node, status: unit.status };
      if (NOT_UP.has(unit.status)) return { ...base, stores: { ok: false, outcome: { state: "not-running", detail: unit.status } } };
      if (access === undefined) return { ...base, stores: { ok: false, outcome: unavailable } };
      let topology: TopologyReadApi;
      try {
        topology = topologyOf(access(unit.id), node);
      } catch (error) {
        return { ...base, stores: { ok: false, outcome: outcomeOf(error) } };
      }
      const stores = await attempt(() => topology.stores(), options.callTimeoutMs, `${id}'s topology stores`);
      // Temporary stores are a node's scratch space, not topology anyone acts on.
      return { ...base, stores: stores.ok ? { ok: true, value: stores.value.filter((store) => store.kind !== "temporary") } : stores };
    }),
    options.concurrency,
  );

  const tasks: (() => Promise<ListReading>)[] = [];
  for (const reader of readers) {
    if (!reader.stores.ok || access === undefined) continue;
    for (const store of reader.stores.value) {
      for (const mapping of TOPOLOGY_MAPPING_KINDS) {
        tasks.push(async () => {
          const result = await attempt(
            () => topologyOf(access(reader.unit), reader.node).transactions({ store, mapping, time: "history" }),
            options.callTimeoutMs,
            `${reader.id}'s ${mapping} list`,
          );
          return { reader: reader.id, store, mapping, result };
        });
      }
    }
  }
  const lists = await limited(tasks, options.concurrency);
  return { readAt: new Date(options.now()).toISOString(), network, readers, lists };
}
