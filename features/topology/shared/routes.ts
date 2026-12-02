// The topology feature's routes, event topic, and CLI commands. One declaration serves the web
// client, the server handlers, and the CLI (PLAN.md section 10.6).

import { route, type CliCommand, type NoParams } from "@sandtable/model";
import type { AdminTopology, TopologyMembers, TopologyTimeline } from "./admin-types.ts";
import type { PartyHosting, TopologySnapshot, VettingMatrix } from "./types.ts";

export const topologyRoutes = {
  // Query, all optional: `unit`, only parties hosted on that unit; `party`, only parties whose
  // alias or id contains the text; `refresh=true`, read from the nodes now instead of the cache.
  parties: route<NoParams, undefined, PartyHosting>("GET", "/api/topology/parties"),
  // Query, optional: `package`, only packages whose name or id contains the text; `refresh=true`.
  vetting: route<NoParams, undefined, VettingMatrix>("GET", "/api/topology/vetting"),
  // Reads both from the nodes now, instead of answering from the short cache.
  refresh: route<NoParams, undefined, TopologySnapshot>("POST", "/api/topology/refresh", "read"),
  // M3, from the Admin API. Query, optional: `synchronizer`, only that synchronizer (an id or the
  // start of one).
  members: route<NoParams, undefined, TopologyMembers>("GET", "/api/topology/members"),
  // Query, all optional: `store` (a store key), `mapping` (a mapping kind), `unit` (entries that
  // name it), `text` (in the key or the description), `limit` (the newest this many).
  transactions: route<NoParams, undefined, TopologyTimeline>("GET", "/api/topology/transactions"),
  // Reads members and transactions from every node's Admin API now.
  adminRefresh: route<NoParams, undefined, AdminTopology>("POST", "/api/topology/admin/refresh", "read"),
} as const;

// The query parameters the GET routes read. `refresh` is "true" to read from the nodes now.
export const PARTIES_QUERY = { unit: "unit", party: "party", app: "app", refresh: "refresh" } as const;
export const VETTING_QUERY = { package: "package", app: "app", refresh: "refresh" } as const;
export const MEMBERS_QUERY = { synchronizer: "synchronizer" } as const;
export const TRANSACTIONS_QUERY = { store: "store", mapping: "mapping", unit: "unit", text: "text", limit: "limit" } as const;

// Feature topics are "<feature>/<name>". `snapshot` carries a TopologySnapshot each time a read
// finds something different from the read before it.
// `admin` carries an AdminTopology each time an Admin API read finds something different.
export const TOPOLOGY_TOPICS = { snapshot: "topology/snapshot", admin: "topology/admin" } as const;

const refresh = {
  name: "refresh",
  description: "Read from the nodes now, instead of from the cache of the last few seconds",
  required: false,
  in: "query",
  kind: "boolean",
} as const;

export const cliCommands: CliCommand[] = [
  {
    name: "parties",
    summary: "List parties and the units that host them. A unit that could not be read is listed as unknown, never as not hosting.",
    route: topologyRoutes.parties,
    arguments: [
      { name: PARTIES_QUERY.unit, description: "Only parties hosted on this unit", required: false, in: "query", kind: "string" },
      { name: PARTIES_QUERY.party, description: "Only parties whose alias or id contains this text", required: false, in: "query", kind: "string" },
      {
        name: PARTIES_QUERY.app,
        description: "Only the parties this app's spec declares or its validators host. Several apps separated by commas",
        required: false,
        in: "query",
        kind: "string",
      },
      refresh,
    ],
  },
  {
    name: "vetting",
    summary: "Show which participants have vetted each package, read from one participant and checked against another.",
    route: topologyRoutes.vetting,
    arguments: [
      { name: VETTING_QUERY.package, description: "Only packages whose name or id contains this text", required: false, in: "query", kind: "string" },
      {
        name: VETTING_QUERY.app,
        description: "Only this app's validators, and the packages uploaded to them. Several apps separated by commas",
        required: false,
        in: "query",
        kind: "string",
      },
      refresh,
    ],
  },
  {
    name: "topology members",
    summary:
      "List each synchronizer's sequencers, mediators, and participants from the Admin API, with the nodes that list each one. A node that could not be read is listed as unknown, never as missing.",
    route: topologyRoutes.members,
    arguments: [{ name: MEMBERS_QUERY.synchronizer, description: "Only this synchronizer: its id or the start of it", required: false, in: "query" }],
  },
  {
    name: "topology transactions",
    summary: "List topology transactions per store, newest first, from the Admin API of the SV and every validator, with the nodes that hold each one.",
    route: topologyRoutes.transactions,
    arguments: [
      { name: TRANSACTIONS_QUERY.store, description: 'Only this store: "synchronizer:<id>" or "authorized:<unit>/<node>"', required: false, in: "query" },
      {
        name: TRANSACTIONS_QUERY.mapping,
        description: "Only this mapping kind, such as party-to-participant or vetted-packages",
        required: false,
        in: "query",
      },
      { name: TRANSACTIONS_QUERY.unit, description: "Only transactions that name this unit", required: false, in: "query" },
      { name: TRANSACTIONS_QUERY.text, description: "Only transactions whose key or description contains this text", required: false, in: "query" },
      { name: TRANSACTIONS_QUERY.limit, description: "Only the newest this many", required: false, in: "query" },
    ],
  },
  {
    name: "topology admin refresh",
    summary: "Read members and topology transactions from every node's Admin API again, instead of from the cache of the last few seconds.",
    route: topologyRoutes.adminRefresh,
    arguments: [],
  },
];
