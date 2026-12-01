// The fixture the fixture daemon serves when it is given none: an SV and four validators in the
// states a developer meets, one departed validator, and a pending plan that adds a validator and
// restarts the shared processes. Built from the builders, so it is a valid model object.

import { addValidatorsPlan, buildEnv, buildLogLines, buildNetworkSnapshot, buildSpec, buildState, instanceIdOf, participantIdOf } from "./builders.ts";
import type { Clock } from "./clock.ts";
import type { FixtureData } from "./fixture-daemon.ts";

export function defaultFixture(clock: Clock): FixtureData {
  const now = clock.now().toISOString();
  const spec = buildSpec({
    validators: ["bank-a", "bank-b", "issuer", "market"],
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
  });
  const state = buildState(spec, {
    createdAt: now,
    intents: { issuer: "stopped" },
    departed: [{ id: "old-bank", instanceId: instanceIdOf("old-bank"), kind: "validator", participantId: participantIdOf("old-bank"), removedAt: now }],
  });
  const snapshot = buildNetworkSnapshot({ spec, state, observedAt: now });
  const network = {
    ...snapshot,
    units: snapshot.units.map((unit) => {
      if (unit.id === "bank-b")
        return { ...unit, status: "degraded" as const, statusDetail: "The validator app's readiness probe fails (HTTP 503). The participant is up." };
      if (unit.id === "market")
        return { ...unit, status: "failed" as const, statusDetail: "Seed step “allocate party trader” failed. Retry it or decide what to do." };
      return unit;
    }),
  };
  const running = network.units.filter((unit) => unit.hosts.includes("canton")).map((unit) => unit.id);
  const plan = addValidatorsPlan(["bank-c"], { id: "plan-0001", specRevision: network.specRevision, createdAt: now, running, sv: "global" });
  return {
    network,
    plans: [plan],
    env: buildEnv(network, {
      parties: {
        "bank-a": { alice: `alice::${participantIdOf("bank-a").split("::")[1]}` },
        "bank-b": { bob: `bob::${participantIdOf("bank-b").split("::")[1]}` },
      },
    }),
    logs: {
      global: buildLogLines("canton", "global", ["Sequencer started", "Mediator started", "Participant sv connected to global"], now),
      "bank-a": buildLogLines("canton", "bank-a", ["Participant bank-a started", "Connected to synchronizer global", "Ledger API ready"], now),
    },
  };
}
