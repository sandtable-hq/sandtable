// The topology feature's server module: party hosting and the vetting matrix, read on demand from
// the Ledger API of every running unit (PLAN.md section 18, M2), and synchronizer members and the
// topology transaction timeline, read from the Admin API of every running node (M3). Read-only: it
// changes nothing on any node.

import { ADMIN_USER, appFilterFor, handler, type Actor, type ServerModule } from "@sandtable/model";
import {
  filterMembers,
  filterPartyHosting,
  filterTimeline,
  filterVettingMatrix,
  MEMBERS_QUERY,
  parseLimit,
  partyHostingOfApps,
  PARTIES_QUERY,
  TOPOLOGY_TOPICS,
  topologyRoutes,
  TRANSACTIONS_QUERY,
  VETTING_QUERY,
  vettingOfApps,
  type AdminTopology,
} from "../shared/index.ts";
import { deriveAdminTopology } from "./admin-derive.ts";
import { readAdminTopology } from "./admin-read.ts";
import { createReadCache, createTopologyCache } from "./cache.ts";
import { deriveSnapshot } from "./derive.ts";
import { readTopology } from "./read.ts";

// Every read is made as the admin user Sandtable has on every participant (PLAN.md section 6.6,
// model names.ts SANDTABLE_USERS). Listing all parties and the vetting of every participant needs
// admin rights.
export const TOPOLOGY_ACTOR: Actor = { userId: ADMIN_USER };

export interface TopologyModuleOptions {
  // How long a read answers requests. Short, because hosting and vetting change when a developer
  // allocates a party or uploads a DAR.
  ttlMs?: number;
  // How long one call to a node may take before the node counts as unreachable.
  callTimeoutMs?: number;
  // How long an Admin API read answers requests. It lists every store of every node, so it is kept
  // a little longer.
  adminTtlMs?: number;
  // Admin API calls in flight at once, across every node.
  adminConcurrency?: number;
  now?: () => number;
}

export const DEFAULT_TTL_MS = 5_000;
export const DEFAULT_CALL_TIMEOUT_MS = 15_000;
export const DEFAULT_ADMIN_TTL_MS = 10_000;
export const DEFAULT_ADMIN_CONCURRENCY = 8;

// The content of an Admin API read without its read times, to tell whether anything changed.
export function adminFingerprint(topology: AdminTopology): string {
  return JSON.stringify({ members: { ...topology.members, readAt: "" }, timeline: { ...topology.timeline, readAt: "" } });
}

export function createTopologyModule(options: TopologyModuleOptions = {}): ServerModule {
  const now = options.now ?? Date.now;
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const cache = createTopologyCache({
    ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
    now,
    read: async (ctx) => deriveSnapshot(await readTopology(ctx, { actor: TOPOLOGY_ACTOR, callTimeoutMs, vettingSources: 2, now })),
    publish: (ctx, snapshot) => ctx.events.publish(TOPOLOGY_TOPICS.snapshot, snapshot),
  });
  const admin = createReadCache<AdminTopology>({
    ttlMs: options.adminTtlMs ?? DEFAULT_ADMIN_TTL_MS,
    now,
    read: async (ctx) =>
      deriveAdminTopology(await readAdminTopology(ctx, { callTimeoutMs, concurrency: options.adminConcurrency ?? DEFAULT_ADMIN_CONCURRENCY, now })),
    publish: (ctx, topology) => ctx.events.publish(TOPOLOGY_TOPICS.admin, topology),
    fingerprint: adminFingerprint,
  });

  return {
    name: "topology",
    routes: [
      handler(topologyRoutes.parties, undefined, async ({ query }, ctx) => {
        const filter = await appFilterFor(ctx.network, query[PARTIES_QUERY.app]);
        const { parties } = await (query[PARTIES_QUERY.refresh] === "true" ? cache.refresh(ctx) : cache.get(ctx));
        const hosting = filterPartyHosting(parties, { unit: query[PARTIES_QUERY.unit], text: query[PARTIES_QUERY.party] });
        return filter === null ? hosting : partyHostingOfApps(hosting, filter);
      }),
      handler(topologyRoutes.vetting, undefined, async ({ query }, ctx) => {
        const filter = await appFilterFor(ctx.network, query[VETTING_QUERY.app]);
        const { vetting } = await (query[VETTING_QUERY.refresh] === "true" ? cache.refresh(ctx) : cache.get(ctx));
        const matrix = filterVettingMatrix(vetting, { text: query[VETTING_QUERY.package] });
        return filter === null ? matrix : vettingOfApps(matrix, filter);
      }),
      handler(topologyRoutes.refresh, undefined, async (_request, ctx) => cache.refresh(ctx)),
      handler(topologyRoutes.members, undefined, async ({ query }, ctx) => {
        const { members } = await admin.get(ctx);
        return filterMembers(members, { synchronizer: query[MEMBERS_QUERY.synchronizer] });
      }),
      handler(topologyRoutes.transactions, undefined, async ({ query }, ctx) => {
        const { timeline } = await admin.get(ctx);
        return filterTimeline(timeline, {
          store: query[TRANSACTIONS_QUERY.store],
          mapping: query[TRANSACTIONS_QUERY.mapping],
          unit: query[TRANSACTIONS_QUERY.unit],
          text: query[TRANSACTIONS_QUERY.text],
          limit: parseLimit(query[TRANSACTIONS_QUERY.limit]),
        });
      }),
      handler(topologyRoutes.adminRefresh, undefined, async (_request, ctx) => admin.refresh(ctx)),
    ],
  };
}

const topology: ServerModule = createTopologyModule();
export default topology;
