// A server context over the testkit's FakeNodeAccess, for this feature's handler tests. The fake
// enforces rights and answers with Canton's error codes, so a refusal in these tests is the one a
// node gives. Only tests import this (a folder named testing is test code for tools/checks).

import {
  READER_USER,
  type ChangeRequest,
  type LedgerRight,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkState,
  type SeedParty,
  type SeedUser,
  type ServerContext,
  type UnitState,
} from "@sandtable/model";
import { FakeClock, FakeNodeAccess, buildNetworkSnapshot, buildPlan, buildSpec, buildState } from "@sandtable/testkit";
import type { RightRequest } from "../../shared/rights.ts";

export interface Harness {
  ctx: ServerContext;
  nodes: FakeNodeAccess;
  spec: NetworkSpec;
  state: NetworkState;
  snapshot: NetworkSnapshot;
  // Party ids by alias, as allocated on the fake.
  parties: Record<string, string>;
  events: { topic: string; data: unknown }[];
  changes: ChangeRequest[];
  logs: string[];
}

export interface HarnessOptions {
  validators?: string[];
  // Parties to allocate, with the alias as the hint, as Sandtable does.
  allocate?: { alias: string; on: string }[];
  // Which allocated aliases state records, as the seed does once it has run.
  record?: string[];
  seedParties?: SeedParty[];
  seedUsers?: SeedUser[];
  // Users to create on the fake. Party rights name an alias from `allocate`, or a party id.
  users?: { id: string; on: string; rights: RightRequest[] }[];
  intents?: Record<string, UnitState["intent"]>;
}

const DEFAULT_PARTIES = [
  { alias: "alice", on: "bank-a" },
  { alias: "bob", on: "bank-b" },
];

// By default bank-a hosts alice and bank-b hosts bob. Every validator has Sandtable's two users.
export function harness(options: HarnessOptions = {}): Harness {
  const validators = options.validators ?? ["bank-a", "bank-b"];
  const nodes = new FakeNodeAccess({ clock: new FakeClock() });
  for (const unit of validators) {
    nodes.addValidator(unit);
    nodes.createUser(unit, READER_USER, [{ kind: "readAsAnyParty" }]);
  }
  const allocations = options.allocate ?? DEFAULT_PARTIES;
  const parties: Record<string, string> = {};
  for (const party of allocations) parties[party.alias] = nodes.allocate(party.on, party.alias);

  const spec = buildSpec({ validators, parties: options.seedParties ?? [], users: options.seedUsers ?? [] });
  const recorded: Record<string, Record<string, string>> = {};
  for (const alias of options.record ?? []) {
    const on = allocations.find((party) => party.alias === alias)?.on;
    const id = parties[alias];
    if (on !== undefined && id !== undefined) recorded[on] = { ...recorded[on], [alias]: id };
  }
  const state = buildState(spec, {
    ...(options.intents === undefined ? {} : { intents: options.intents }),
    units: Object.fromEntries(Object.entries(recorded).map(([unit, map]) => [unit, { parties: map }])),
  });
  for (const user of options.users ?? []) {
    nodes.createUser(
      user.on,
      user.id,
      user.rights.map((right): LedgerRight => ("party" in right ? { kind: right.kind, party: parties[right.party] ?? right.party } : right)),
    );
  }
  const snapshot = buildNetworkSnapshot({ spec, state });
  const events: Harness["events"] = [];
  const changes: ChangeRequest[] = [];
  const logs: string[] = [];
  const ctx: ServerContext = {
    paths: { specDir: "/tmp/spec", stateDir: "/tmp/spec/.sandtable/demo" },
    network: {
      snapshot: async () => snapshot,
      subscribe: () => () => undefined,
      lock: async () => null,
      spec: async () => spec,
      state: async () => state,
      env: async () => {
        throw new Error("not used");
      },
      token: () => Promise.reject(new Error("not used")),
      change: async (request) => {
        changes.push(request);
        return buildPlan({ title: "Add to the spec", state: "done" });
      },
    },
    nodes,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: (topic, data) => events.push({ topic, data }) },
    log: (message) => logs.push(message),
  };
  return { ctx, nodes, spec, state, snapshot, parties, events, changes, logs };
}
