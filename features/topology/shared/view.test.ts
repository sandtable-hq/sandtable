import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cliCommands,
  columnTitle,
  filterParties,
  filterVettingMatrix,
  hintOf,
  hostingBadges,
  hostingSentence,
  isTopologySnapshot,
  packageLabel,
  participantName,
  presentCell,
  presentRead,
  readProblems,
  readSentence,
  shortId,
  sourceSentence,
  topologyRoutes,
  partyHostingOfApps,
  vettingOfApps,
  vettingView,
  type PartyRow,
  type UnitRead,
  type VettingColumn,
  type VettingMatrix,
} from "./index.ts";

function party(overrides: Partial<PartyRow> & { party: string }): PartyRow {
  return { hint: hintOf(overrides.party), alias: null, aliasOn: null, inSpec: false, operatorOf: null, hostedOn: [], unknownOn: [], ...overrides };
}

const ok = { state: "ok" as const, detail: null };

function unitRead(unit: string, parties: UnitRead["parties"] = ok): UnitRead {
  return { unit, kind: "validator", status: "running", participantId: `PAR::${unit}::1220`, parties, packages: ok, hosted: parties.state === "ok" ? 1 : null };
}

function column(label: string, synchronizerId: string | null, origin: VettingColumn["origin"] = "unit"): VettingColumn {
  return {
    key: `${label}@${synchronizerId ?? ""}`,
    participantId: `PAR::${label}::1220`,
    unit: origin === "foreign" ? null : label,
    origin,
    synchronizerId,
    label,
  };
}

function matrix(overrides: Partial<VettingMatrix> = {}): VettingMatrix {
  return {
    readAt: "2026-11-30T12:00:00.000Z",
    source: "sv",
    check: "bank-a",
    attempts: [
      { unit: "sv", read: ok },
      { unit: "bank-a", read: ok },
    ],
    disagreements: [],
    synchronizers: ["global::1", "private::2"],
    columns: [column("sv", "global::1"), column("bank-a", "global::1"), column("bank-a", "private::2")],
    rows: [
      {
        packageId: "pkg-app",
        name: "my-app",
        version: "1.0.0",
        uploadedTo: ["bank-a"],
        cells: [{ kind: "not-vetted" }, { kind: "vetted" }, { kind: "unknown", reason: "lagging" }],
      },
      { packageId: "pkg-amulet", name: "splice-amulet", version: "1.9.0", uploadedTo: [], cells: [{ kind: "vetted" }, { kind: "vetted" }, { kind: "vetted" }] },
      { packageId: "abcdef0123456789abcdef", name: null, version: null, uploadedTo: [], cells: [{ kind: "vetted" }] },
    ],
    units: [unitRead("sv"), unitRead("bank-a")],
    ...overrides,
  };
}

test("every route lives under /api/topology and every CLI command calls one of them", () => {
  const routes = Object.values(topologyRoutes);
  assert.ok(routes.every((r) => r.path.startsWith("/api/topology/")));
  assert.deepEqual(
    cliCommands.map((c) => [c.name, c.route.method, c.route.path, c.arguments.map((a) => `${a.in}:${a.name}`)]),
    [
      ["parties", "GET", "/api/topology/parties", ["query:unit", "query:party", "query:app", "query:refresh"]],
      ["vetting", "GET", "/api/topology/vetting", ["query:package", "query:app", "query:refresh"]],
      ["topology members", "GET", "/api/topology/members", ["query:synchronizer"]],
      ["topology transactions", "GET", "/api/topology/transactions", ["query:store", "query:mapping", "query:unit", "query:text", "query:limit"]],
      ["topology admin refresh", "POST", "/api/topology/admin/refresh", []],
    ],
  );
  assert.ok(cliCommands.every((c) => routes.includes(c.route as (typeof routes)[number])));
});

test("ids are shortened for display and keep their meaning", () => {
  assert.equal(hintOf("alice::1220abcdef"), "alice");
  assert.equal(hintOf("no-separator"), "no-separator");
  assert.equal(shortId("alice::1220abcdef0123"), "alice::1220abcd…");
  assert.equal(shortId("alice::1220"), "alice::1220");
  assert.equal(shortId("0123456789abcdef0123", 12), "0123456789ab…", "a package id keeps its first characters");
  assert.equal(shortId("bank-a"), "bank-a");
  assert.equal(participantName("PAR::bank-a::1220abcd"), "bank-a");
  assert.equal(participantName("bank-a::1220abcd"), "bank-a");
  assert.equal(participantName("bank-a"), "bank-a");
});

test("parties filter by alias or id, ignoring case, and by hosting unit", () => {
  const rows = [
    party({ party: "alice::1220aa", alias: "alice", hostedOn: ["bank-a"] }),
    party({ party: "bob::1220bb", alias: "bob", hostedOn: ["bank-b"] }),
    party({ party: "st-banka-1::1220aa", operatorOf: "bank-a", hostedOn: ["bank-a"], unknownOn: ["bank-b"] }),
  ];
  assert.deepEqual(
    filterParties(rows, { text: " ALI " }).map((r) => r.party),
    ["alice::1220aa"],
  );
  assert.deepEqual(
    filterParties(rows, { text: "1220aa" }).map((r) => r.party),
    ["alice::1220aa", "st-banka-1::1220aa"],
  );
  assert.deepEqual(
    filterParties(rows, { unit: "bank-b" }).map((r) => r.party),
    ["bob::1220bb"],
    "only parties the unit hosts, not those whose hosting there is unknown",
  );
  assert.equal(filterParties(rows, {}).length, 3);
});

test("a party's hosting is described without claiming what was not read", () => {
  const multi = party({ party: "p::1", hostedOn: ["bank-a", "bank-b"], unknownOn: ["bank-c"] });
  assert.equal(hostingSentence(multi), "Hosted on bank-a and bank-b. Unknown on bank-c, which was not read.");
  assert.equal(hostingSentence(party({ party: "p::1", hostedOn: ["sv"] })), "Hosted on sv.");
  assert.equal(hostingSentence(party({ party: "p::1", unknownOn: ["bank-c"] })), "No unit that was read hosts it. Unknown on bank-c, which was not read.");
  assert.match(hostingSentence(party({ party: "p::1" })), /^No unit of this network hosts it\./);
});

test("hosting badges name the hosts, and count the unknown units unless they are all there is", () => {
  const badges = (hostedOn: string[], unknownOn: string[]) => hostingBadges(party({ party: "p::1", hostedOn, unknownOn })).map((b) => `${b.state}:${b.label}`);
  assert.deepEqual(badges(["bank-a", "bank-b"], []), ["hosts:bank-a", "hosts:bank-b"]);
  assert.deepEqual(badges(["bank-a"], ["bank-b", "bank-c"]), ["hosts:bank-a", "unknown:+2 unknown"]);
  assert.deepEqual(badges([], ["bank-b", "bank-c"]), ["unknown:bank-b?", "unknown:bank-c?"]);
  assert.deepEqual(badges([], ["a", "b", "c", "d"]), ["unknown:unknown on 4 units"]);
  assert.deepEqual(badges([], []), []);
  const counted = hostingBadges(party({ party: "p::1", hostedOn: ["sv"], unknownOn: ["bank-b", "bank-c"] }))[1];
  assert.equal(counted?.title, "Unknown on bank-b and bank-c, which were not read.");
});

test("read outcomes read as sentences, and problems are listed per unit", () => {
  assert.equal(readSentence("bank-c", { state: "not-running", detail: "parked" }), "bank-c was not read, because it is not running: parked.");
  assert.equal(readSentence("bank-b", { state: "unreachable", detail: "connection refused" }), "bank-b could not be reached: connection refused.");
  assert.equal(readSentence("bank-b", { state: "unauthorized", detail: null }), "bank-b refused Sandtable's user.");
  assert.equal(readSentence("sv", { state: "failed", detail: "protocol: bad body" }), "Reading sv failed: protocol: bad body.");
  const units = [unitRead("sv"), unitRead("bank-b", { state: "unreachable", detail: "down" })];
  assert.deepEqual(readProblems(units, "parties"), [{ unit: "bank-b", sentence: "bank-b could not be reached: down." }]);
  assert.deepEqual(readProblems(units, "packages"), []);
});

test("a failed read is drawn as unknown, a unit that is not running as neutral", () => {
  assert.deepEqual(
    (["ok", "not-running", "unreachable", "unauthorized", "failed"] as const).map((state) => {
      const p = presentRead("bank-a", { state, detail: null });
      return [p.label, p.tone, p.glyph];
    }),
    [
      ["read", "ok", "dot"],
      ["not running", "neutral", "ring"],
      ["unreachable", "unknown", "question"],
      ["unauthorized", "unknown", "question"],
      ["read failed", "unknown", "question"],
    ],
  );
  assert.equal(presentRead("bank-a", { state: "unreachable", detail: "down" }).title, "bank-a could not be reached: down.");
});

test("the vetting view shows one synchronizer's columns, and the first by default", () => {
  const all = vettingView(matrix(), {});
  assert.equal(all.synchronizer, "global::1");
  assert.deepEqual(
    all.columns.map((c) => c.label),
    ["sv", "bank-a"],
  );
  assert.deepEqual(
    all.rows.map((r) => [r.row.packageId, r.cells.map((c) => c.kind), r.vetted]),
    [
      ["pkg-app", ["not-vetted", "vetted"], 1],
      ["pkg-amulet", ["vetted", "vetted"], 2],
      // A cell missing from the response is unknown, never vetted or not.
      ["abcdef0123456789abcdef", ["vetted", "unknown"], 1],
    ],
  );

  const second = vettingView(matrix(), { synchronizer: "private::2", text: "APP" });
  assert.deepEqual([second.synchronizer, second.columns.map((c) => c.key), second.total], ["private::2", ["bank-a@private::2"], 3]);
  assert.deepEqual(
    second.rows.map((r) => r.cells),
    [[{ kind: "unknown", reason: "lagging" }]],
  );

  assert.equal(vettingView(matrix(), { synchronizer: "gone::3" }).synchronizer, "global::1", "an unknown synchronizer falls back to the first");
  const none = vettingView(matrix({ synchronizers: [], columns: [column("sv", null)] }), {});
  assert.deepEqual([none.synchronizer, none.columns.map((c) => c.label)], [null, ["sv"]]);
});

test("the vetting filter matches the package name or id", () => {
  assert.deepEqual(
    filterVettingMatrix(matrix(), { text: "amulet" }).rows.map((r) => r.packageId),
    ["pkg-amulet"],
  );
  assert.deepEqual(
    filterVettingMatrix(matrix(), { text: "ABCDEF" }).rows.map((r) => r.packageId),
    ["abcdef0123456789abcdef"],
  );
  assert.equal(filterVettingMatrix(matrix(), { text: "" }).rows.length, 3);
});

test("cells and columns say what they mean", () => {
  const sv = column("sv", "global::1");
  assert.deepEqual(presentCell({ kind: "vetted" }, sv), { label: "vetted", tone: "ok", glyph: "dot", title: "sv has vetted this package." });
  assert.equal(presentCell({ kind: "not-vetted" }, sv).tone, "neutral");
  assert.deepEqual(presentCell({ kind: "unknown", reason: "sv and bank-a disagree" }, sv), {
    label: "unknown",
    tone: "unknown",
    glyph: "question",
    title: "sv and bank-a disagree",
  });
  assert.equal(columnTitle(column("c1 (departed)", "g", "departed")), "PAR::c1 (departed)::1220 A removed unit, still on the synchronizer.");
  assert.equal(columnTitle({ ...sv, participantId: null }), "Participant id unknown.");
  assert.equal(packageLabel(matrix().rows[0]!), "my-app 1.0.0");
  assert.equal(packageLabel(matrix().rows[2]!), "abcdef012345…");
  assert.equal(packageLabel({ ...matrix().rows[0]!, version: null }), "my-app");
});

test("the source of the matrix is described, with the participants that did not answer", () => {
  assert.equal(sourceSentence(matrix()), "Read from sv and checked against bank-a.");
  assert.equal(
    sourceSentence(
      matrix({
        check: null,
        attempts: [
          { unit: "sv", read: ok },
          { unit: "bank-a", read: { state: "unreachable", detail: "down" } },
        ],
      }),
    ),
    "Read from sv. No second participant answered, so it is not cross-checked. bank-a could not be reached: down.",
  );
  assert.match(sourceSentence(matrix({ source: null, check: null, attempts: [] })), /^No unit could be read/);
  assert.match(sourceSentence(matrix({ source: null, check: null, attempts: [{ unit: "sv", read: { state: "unauthorized", detail: null } }] })), /sv refused/);
});

test("only a message shaped like a snapshot is taken from the event topic", () => {
  const parties = { readAt: "t", units: [], parties: [] };
  assert.ok(isTopologySnapshot({ parties, vetting: matrix() }));
  assert.ok(!isTopologySnapshot(null));
  assert.ok(!isTopologySnapshot({ parties }));
  assert.ok(!isTopologySnapshot({ parties: { readAt: "t" }, vetting: matrix() }));
});

test("under the app filter, the vetting view keeps its validators' columns and the packages uploaded to them", () => {
  const view = vettingView(matrix(), { shows: (unit) => unit === "bank-a" });
  assert.deepEqual(
    view.columns.map((c) => c.label),
    ["bank-a"],
  );
  assert.deepEqual(
    view.rows.map((r) => [r.row.packageId, r.cells.map((c) => c.kind)]),
    [["pkg-app", ["vetted"]]],
  );
  assert.equal(view.total, 1, "out of the packages the filter keeps");
});

test("the vetting matrix and party hosting narrowed to an app, as the CLI's --app asks", () => {
  const shows = {
    showsUnit: (unit: string) => unit === "bank-a",
    showsParty: (_party: string, hostedOn: readonly string[] = []) => hostedOn.includes("bank-a"),
  };
  const narrowed = vettingOfApps(matrix(), shows);
  assert.deepEqual(
    narrowed.columns.map((c) => c.key),
    ["bank-a@global::1", "bank-a@private::2"],
  );
  assert.deepEqual(
    narrowed.rows.map((r) => [r.packageId, r.cells.map((c) => c.kind)]),
    [["pkg-app", ["vetted", "unknown"]]],
  );
  assert.deepEqual(
    narrowed.units.map((u) => u.unit),
    ["bank-a"],
  );
  const party = (id: string, hostedOn: string[]) => ({
    party: id,
    hint: id,
    alias: null,
    aliasOn: null,
    inSpec: null,
    operatorOf: null,
    hostedOn,
    unknownOn: [],
  });
  const hosting = partyHostingOfApps(
    { readAt: "t", units: [unitRead("sv"), unitRead("bank-a")], parties: [party("alice::1", ["bank-a"]), party("sv::2", ["sv"])] },
    shows,
  );
  assert.deepEqual([hosting.parties.map((p) => p.party), hosting.units.map((u) => u.unit)], [["alice::1"], ["bank-a"]]);
});
