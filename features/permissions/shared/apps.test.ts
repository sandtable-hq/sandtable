import assert from "node:assert/strict";
import { test } from "node:test";
import { appFilterOf, type AppDef } from "@sandtable/model";
import { partiesOfApps, usersOfApps } from "./apps.ts";
import type { PartiesResponse, UsersResponse } from "./types.ts";

const apps: AppDef[] = [
  { id: "dex", title: "DEX", source: { kind: "path", path: "d.json" }, validators: ["market"], parties: ["dex"], users: ["dex-app"], dars: [] },
];
const filter = appFilterOf(apps, { apps: [{ id: "dex", title: "DEX", validators: ["market"], parties: { dex: "dex::1" }, users: ["dex-app"] }] }, ["dex"]);

const user = (id: string, unit: string) => ({
  id,
  unit,
  primaryParty: null,
  rights: [],
  specOnly: [],
  inSpec: true,
  sandtable: null,
  adoptable: false,
  notAdoptable: null,
  deletable: true,
  notDeletable: null,
});

test("the app filter keeps its validators' users, and the parties its spec declares or its validators host", () => {
  const users: UsersResponse = {
    units: [
      { unit: "bank-a", status: "ok", users: [user("alice-app", "bank-a")], missing: [], parties: [] },
      { unit: "market", status: "ok", users: [user("dex-app", "market"), user("ops", "market")], missing: [], parties: [] },
      { unit: "issuer", status: "unknown", reason: "down", code: null },
    ],
  };
  const kept = usersOfApps(users, filter);
  assert.deepEqual(
    kept.units.map((unit) => [unit.unit, unit.status === "ok" ? unit.users.map((u) => u.id) : unit.status]),
    [["market", ["dex-app", "ops"]]],
  );

  const parties: PartiesResponse = {
    query: null,
    parties: [
      { id: "dex::1", alias: "dex", hostedOn: ["market"], inSpec: true, units: [] },
      { id: "trader::2", alias: null, hostedOn: ["market"], inSpec: false, units: [] },
      { id: "alice::3", alias: "alice", hostedOn: ["bank-a"], inSpec: true, units: [] },
    ],
    unknown: [
      { unit: "market", reason: "x" },
      { unit: "bank-a", reason: "y" },
    ],
    notes: [],
  };
  const shown = partiesOfApps(parties, filter);
  assert.deepEqual(
    shown.parties.map((party) => party.id),
    ["dex::1", "trader::2"],
  );
  assert.deepEqual(
    shown.unknown.map((item) => item.unit),
    ["market"],
  );
});
