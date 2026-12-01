// The collector scenarios of PLAN.md section 8.6, built on the fake nodes: a clean run, a reconnect
// in the middle of a page, duplicate delivery, a stopped unit, an unauthorized read, a pruned offset,
// a validator that lags, reassignment events, and topology events in the update stream.
//
// Each scenario is a small world, the NodeAccess a collector receives (with the scenario's fault
// wrapped around the unit's Ledger API), and what a correct collector ends with after it has read
// everything it can. The expectations come from the world itself, read without the fault.

import { NodeError, type Actor, type CollectorState, type LedgerUpdate, type NodeAccess, type UpdateKind } from "@sandtable/model";
import { FakeClock } from "./clock.ts";
import { FakeNodeAccess, type FakeLedgerApi } from "./fake-nodes.ts";

export const COLLECTOR_SCENARIOS = [
  "clean-run",
  "reconnect-mid-page",
  "duplicate-delivery",
  "unit-stopped",
  "unauthorized",
  "pruned-offset",
  "lagging-validator",
  "reassignment-events",
  "topology-events",
] as const;
export type CollectorScenarioName = (typeof COLLECTOR_SCENARIOS)[number];

// The participant-wide reader Sandtable creates on each participant (PLAN.md section 8.2).
export const READER_USER = "st-reader";

export interface CollectorScenario {
  name: CollectorScenarioName;
  description: string;
  world: FakeNodeAccess;
  clock: FakeClock;
  // What the collector receives.
  nodes: NodeAccess;
  // The unit whose updates are collected, as the reader user.
  unit: string;
  actor: Actor;
  synchronizerId: string;
  // Whether the network service reports the unit's intent as running.
  intent: "running" | "stopped";
  expected: {
    state: CollectorState;
    // Each update the collector holds, once, in offset order.
    offsets: number[];
    updateIds: string[];
    kinds: UpdateKind[];
    // The first offset the collector holds when older history cannot be read. Null when it holds
    // everything from the start.
    coverageStartOffset: number | null;
    note: string;
  };
}

// Wraps one unit's Ledger API.
export function wrapLedger(nodes: NodeAccess, unit: string, wrap: (api: FakeLedgerApi) => FakeLedgerApi): NodeAccess {
  return {
    ledger: (target, actor) => {
      const api = nodes.ledger(target, actor) as FakeLedgerApi;
      return target === unit ? wrap(api) : api;
    },
    validatorApp: (target) => nodes.validatorApp(target),
    svApp: () => nodes.svApp(),
    scan: () => nodes.scan(),
  };
}

// Every update the unit holds, read in pages, as a collector without faults would.
export async function readAll(nodes: NodeAccess, unit: string, actor: Actor, afterOffset = 0, pageSize = 2): Promise<LedgerUpdate[]> {
  const ledger = nodes.ledger(unit, actor);
  const updates: LedgerUpdate[] = [];
  let offset = afterOffset;
  for (;;) {
    const page = await ledger.updatesPage({ afterOffset: offset, maxPageSize: pageSize, filter: { kind: "any-party" } });
    updates.push(...page.updates);
    if (page.updates.length === 0 || page.highestOffset <= offset) return updates;
    offset = page.highestOffset;
  }
}

interface Base {
  world: FakeNodeAccess;
  clock: FakeClock;
  alice: string;
  bob: string;
}

// An SV and two validators. bank-a hosts alice, bank-b hosts bob, and alice has created five
// contracts that bob observes. bank-a has the reader user.
function base(): Base {
  const clock = new FakeClock(undefined, { stepMs: 1000 });
  const world = new FakeNodeAccess({ clock });
  world.addValidator("bank-a");
  world.addValidator("bank-b");
  const alice = world.allocate("bank-a", "alice");
  const bob = world.allocate("bank-b", "bob");
  world.createUser("bank-a", READER_USER, [{ kind: "readAsAnyParty" }]);
  world.createUser("bank-b", READER_USER, [{ kind: "readAsAnyParty" }]);
  for (let index = 1; index <= 5; index++) {
    world.submitAs("bank-a", {
      actAs: [alice],
      commands: [{ kind: "create", templateId: "pkg:Main:Iou", arguments: { issuer: alice, owner: bob, amount: `${index}.0` } }],
    });
  }
  return { world, clock, alice, bob };
}

const reader: Actor = { userId: READER_USER };

async function expectFrom(
  world: FakeNodeAccess,
  unit: string,
  afterOffset = 0,
): Promise<Pick<CollectorScenario["expected"], "offsets" | "updateIds" | "kinds">> {
  const updates = await readAll(world, unit, reader, afterOffset);
  return {
    offsets: updates.map((update) => update.header.offset),
    updateIds: updates.map((update) => update.header.updateId),
    kinds: updates.map((update) => update.header.kind),
  };
}

export async function collectorScenario(name: CollectorScenarioName): Promise<CollectorScenario> {
  const { world, clock, alice, bob } = base();
  const make = async (fields: {
    description: string;
    unit?: string;
    nodes?: NodeAccess;
    actor?: Actor;
    intent?: "running" | "stopped";
    state: CollectorState;
    note: string;
    afterOffset?: number;
    coverageStartOffset?: number | null;
    nothing?: boolean;
  }): Promise<CollectorScenario> => {
    const unit = fields.unit ?? "bank-a";
    const expected = fields.nothing ? { offsets: [], updateIds: [], kinds: [] } : await expectFrom(world, unit, fields.afterOffset ?? 0);
    return {
      name,
      description: fields.description,
      world,
      clock,
      nodes: fields.nodes ?? world,
      unit,
      actor: fields.actor ?? reader,
      synchronizerId: world.synchronizerId,
      intent: fields.intent ?? "running",
      expected: { ...expected, state: fields.state, coverageStartOffset: fields.coverageStartOffset ?? null, note: fields.note },
    };
  };

  switch (name) {
    case "clean-run":
      return make({ description: "Every read succeeds.", state: "live", note: "Every update once, in offset order." });

    case "reconnect-mid-page": {
      // The second page is lost with the connection. The collector reads it again from the last
      // offset it stored.
      let pages = 0;
      const nodes = wrapLedger(world, "bank-a", (api) => ({
        ...api,
        updatesPage: async (input) => {
          pages += 1;
          if (pages === 2) throw new NodeError("unreachable", "the connection was reset in the middle of a page");
          return api.updatesPage(input);
        },
      }));
      return make({
        description: "The connection drops while the second page is read.",
        nodes,
        state: "live",
        note: "No update is lost or held twice after the retry.",
      });
    }

    case "duplicate-delivery": {
      // Every page after the first starts with the last update of the page before it.
      let pages = 0;
      const nodes = wrapLedger(world, "bank-a", (api) => ({
        ...api,
        updatesPage: async (input) => {
          pages += 1;
          return api.updatesPage(pages === 1 ? input : { ...input, afterOffset: Math.max(0, input.afterOffset - 1) });
        },
      }));
      return make({
        description: "Pages overlap by one update.",
        nodes,
        state: "live",
        note: "Storing by unit instance and offset makes the duplicate harmless.",
      });
    }

    case "unit-stopped":
      world.setParticipantStatus("bank-a", "down");
      return make({
        description: "The unit is parked: its participant cannot be reached.",
        intent: "stopped",
        state: "paused",
        nothing: true,
        note: "Intent is stopped, so the collector is paused. With intent running it would be offline. Either way the unit's updates are unknown, never absent.",
      });

    case "unauthorized":
      world.createUser("bank-a", "no-rights", []);
      return make({
        description: "The reader has no right to read as any party.",
        actor: { userId: "no-rights" },
        state: "unauthorized",
        nothing: true,
        note: "Reads fail with PERMISSION_DENIED. Nothing is shown as absent.",
      });

    case "pruned-offset": {
      world.prune("bank-a", 3);
      return make({
        description: "bank-a pruned offsets 1 to 3. Reading from the start fails with PARTICIPANT_PRUNED_DATA_ACCESSED.",
        afterOffset: 3,
        coverageStartOffset: 4,
        state: "pruned-gap",
        note: "The collector reads the pruned offset (latestPrunedOffset, /v2/state/latest-pruned-offsets on a node), starts after it, and reports the gap.",
      });
    }

    case "lagging-validator": {
      world.lag("bank-b");
      for (let index = 6; index <= 7; index++) {
        world.submitAs("bank-a", {
          actAs: [alice],
          commands: [{ kind: "create", templateId: "pkg:Main:Iou", arguments: { issuer: alice, owner: bob, amount: `${index}.0` } }],
        });
      }
      return make({
        description: "bank-b stopped observing new record times before the last two transactions.",
        unit: "bank-b",
        state: "lagging",
        note: "bank-b's ledger end reports a record time behind the synchronizer's, which bank-a has reached.",
      });
    }

    case "reassignment-events": {
      const privateSync = world.addSynchronizer("private-1");
      world.connect("bank-a", privateSync);
      world.appendUpdate({ kind: "reassignment", synchronizer: world.synchronizerId, witnesses: [alice], units: ["bank-a"] });
      world.appendUpdate({ kind: "reassignment", synchronizer: privateSync, witnesses: [alice], units: ["bank-a"] });
      return make({
        description: "A contract of alice's is unassigned from global and assigned to private-1.",
        state: "live",
        note: "Reassignment updates are kept with their own kind and synchronizer.",
      });
    }

    case "topology-events":
      world.allocate("bank-a", "carol");
      world.allocate("bank-a", "dave");
      return make({
        description: "Two more parties are allocated on bank-a.",
        state: "live",
        note: "Party allocations arrive as topology updates between transactions.",
      });
  }
}
