import assert from "node:assert/strict";
import { test } from "node:test";
import { appFilterOf, type AppDef } from "@sandtable/model";
import { darsOfApps, partiesOfApps, usersOfApps } from "./apps.ts";
import type { DarListResponse, DarRow } from "./types.ts";

const apps: AppDef[] = [
  {
    id: "dex",
    title: "DEX",
    source: { kind: "path", path: "d.json" },
    validators: ["market"],
    parties: ["dex"],
    users: ["dex-app"],
    dars: ["dex/dex-1.0.0.dar"],
  },
];
const filter = appFilterOf(apps, { apps: [{ id: "dex", title: "DEX", validators: ["market"], parties: { dex: "dex::1" }, users: ["dex-app"] }] }, ["dex"]);

const row = (key: string, specPath: string | null, onMarket: "yes" | "no"): DarRow => ({
  key,
  sha256: key,
  fileName: `${key}.dar`,
  mainPackage: null,
  stored: null,
  specEntries: specPath === null ? [] : [{ path: specPath, on: ["market"] }],
  units: [
    { unit: "bank-a", inSpec: false, onNode: "yes", reason: null },
    { unit: "market", inSpec: specPath !== null, onNode: onMarket, reason: null },
  ],
});

test("the app filter keeps its validators' columns and the DARs its spec declares or its validators hold", () => {
  const data: DarListResponse = {
    validators: ["bank-a", "market"],
    dars: [row("dex", "dex/dex-1.0.0.dar", "no"), row("uploaded", null, "yes"), row("traders", null, "no")],
    notes: [],
  };
  const kept = darsOfApps(data, filter);
  assert.deepEqual(kept.validators, ["market"]);
  assert.deepEqual(
    kept.dars.map((dar) => [dar.key, dar.units.map((unit) => unit.unit)]),
    [
      ["dex", ["market"]],
      ["uploaded", ["market"]],
    ],
  );
});

test("parties and users are those of the selected apps' validators", () => {
  const party = (id: string, unit: string) => ({ id, unit, alias: null, local: true, inSpec: false, hint: id, adoptable: false, notAdoptable: null });
  const parties = partiesOfApps(
    {
      units: [
        { unit: "bank-a", status: "ok", parties: [party("alice::1", "bank-a")], missing: [] },
        { unit: "market", status: "ok", parties: [party("dex::1", "market"), party("trader::2", "market")], missing: [] },
      ],
    },
    filter,
  );
  assert.deepEqual(
    parties.units.map((unit) => [unit.unit, unit.status === "ok" ? unit.parties.map((p) => p.id) : []]),
    [["market", ["dex::1", "trader::2"]]],
  );
  const user = (id: string, unit: string) => ({
    id,
    unit,
    primaryParty: null,
    rights: [],
    inSpec: false,
    sandtable: false,
    adoptable: false,
    notAdoptable: null,
  });
  const users = usersOfApps(
    {
      units: [
        { unit: "bank-a", status: "ok", users: [user("alice-app", "bank-a")] },
        { unit: "market", status: "unknown", reason: "down" },
      ],
    },
    filter,
  );
  assert.deepEqual(
    users.units.map((unit) => unit.unit),
    ["market"],
  );
});
