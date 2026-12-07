// The traffic feature's routes and CLI commands (PLAN.md sections 10.6 and 17). One declaration
// serves the web client, the server handlers, the CLI, and the agents' tools.

import { z } from "zod";
import { route, type CliCommand, type NoParams } from "@sandtable/model";
import type { MembersTraffic, PricesView, TrafficParametersView, TransactionTraffic } from "./types.ts";

// An absent or null body means no options, so a CLI call without options is valid.
const orEmpty = (value: unknown): unknown => value ?? {};

export const TransactionRequestSchema = z.preprocess(
  orEmpty,
  z.strictObject({
    // The unit to read the update from, such as the one the Ledger screen showed it on. Absent: every
    // participant unit is asked until one has it.
    unit: z.string().trim().min(1).optional(),
  }),
);
export type TransactionRequest = z.output<typeof TransactionRequestSchema>;

export const trafficRoutes = {
  // The synchronizer's traffic parameters, from the SV's sequencer.
  parameters: route<NoParams, undefined, TrafficParametersView>("GET", "/api/traffic/parameters"),
  // One transaction's envelopes, as the sequencer charged them, with the views the mediator saw and
  // the participants each went to.
  transaction: route<{ updateId: string }, TransactionRequest, TransactionTraffic>("POST", "/api/traffic/transactions/:updateId", "read"),
  // Every member's traffic now, and the daemon's samples since it started.
  members: route<NoParams, undefined, MembersTraffic>("GET", "/api/traffic/members"),
  // MainNet's dated snapshot of traffic fees and prices: the newer of stacks/networks/mainnet.json and
  // the person's refresh in Sandtable's home.
  prices: route<NoParams, undefined, PricesView>("GET", "/api/traffic/prices"),
  // Reads MainNet's fees and prices again, from the address the snapshot names, and keeps them in
  // Sandtable's home, networks/mainnet.json.
  refreshPrices: route<NoParams, undefined, PricesView>("POST", "/api/traffic/prices/refresh"),
} as const;

// Feature topics are "<feature>/<name>". `members` carries nothing: the daemon took a new sample, so an
// open screen reads the members again.
export const TRAFFIC_TOPICS = { members: "traffic/members" } as const;

// How often the daemon samples every member's traffic, and how many samples it keeps per member:
// two hours.
export const SAMPLE_EVERY_MS = 30_000;
export const MAX_SAMPLES = 240;

export const cliCommands: CliCommand[] = [
  {
    name: "traffic prices",
    summary:
      "Show MainNet's traffic fees and prices from Sandtable's dated snapshot: the free allowance, the price per MB in USD and Canton Coin, the minimum top-up, and when and where they were read",
    route: trafficRoutes.prices,
    arguments: [],
  },
  {
    name: "traffic refresh",
    summary:
      "Read MainNet's traffic fees and prices again, from the address Sandtable's snapshot was read from, and keep them in Sandtable's home, where the Traffic screen and traffic prices use them until a newer Sandtable brings newer ones",
    route: trafficRoutes.refreshPrices,
    arguments: [],
    // It changes no node and loses nothing but an earlier refresh of public prices, which reading
    // them again brings back.
    destructive: false,
  },
  {
    name: "traffic params",
    summary:
      "Show the synchronizer's traffic parameters: the free allowance and its window, the scaling factor, the base event cost, and whether confirmation responses are free",
    route: trafficRoutes.parameters,
    arguments: [],
  },
  {
    name: "traffic tx",
    summary:
      "Show what a transaction cost: each envelope as the sequencer charged it, the views on it and the participants it went to, and the size that gives each cost",
    route: trafficRoutes.transaction,
    arguments: [
      { name: "updateId", description: "The transaction's update id", required: true, in: "path" },
      {
        name: "unit",
        description: "The unit to read the update from. Without it, every participant unit is asked",
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "traffic members",
    summary:
      "Show every member's traffic on the synchronizer now, the samples the daemon took since it started, and for each participant what it spent between samples beyond its transactions",
    route: trafficRoutes.members,
    arguments: [],
  },
];
