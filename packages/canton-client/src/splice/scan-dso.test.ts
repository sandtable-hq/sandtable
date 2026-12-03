// Scan's DSO info, for a network's traffic fees and prices. The response is built from Scan's
// OpenAPI (GetDsoInfoResponseV1) and the Daml types at the stack's Splice tag, not recorded from a
// Scan: the first refresh against a real one checks it. The fees are Splice's defaults (spike F27);
// the later schedule entry and the round's prices are made up.

import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { decodeDsoTraffic, readDsoTraffic, readScanTraffic, scanApiBase } from "./scan-dso.ts";

const DSO = "DSO::1220ffea6ae4973038b17fc2a818b64008a2f9e3e35eb1799e56581b759e750e8892";

const fees = (extraTrafficPrice: string, burstAmount: string | number) => ({
  decentralizedSynchronizer: {
    fees: {
      baseRateTrafficLimits: { burstAmount, burstWindow: { microseconds: "1200000000" } },
      extraTrafficPrice,
      readVsWriteScalingFactor: "4",
      minTopupAmount: "200000",
    },
  },
});

const contract = (payload: object) => ({
  contract: { template_id: "pkg:Module:Template", contract_id: "00abc", payload, created_event_blob: "", created_at: "2026-11-01T00:00:00Z" },
  domain_id: "global-domain::1220aa",
});

function dsoInfo(options: { future?: unknown[]; trafficPrice?: string | null; svs?: unknown } = {}) {
  return {
    sv_user: "sv1",
    sv_party_id: "sv1::1220aa",
    dso_party_id: DSO,
    voting_threshold: 2,
    latest_mining_round: contract({
      dso: DSO,
      round: { number: "12345" },
      amuletPrice: "0.0050000000",
      opensAt: "2026-12-02T10:00:00Z",
      ...(options.trafficPrice === undefined ? {} : { trafficPrice: options.trafficPrice }),
    }),
    amulet_rules: contract({ dso: DSO, configSchedule: { initialValue: fees("16.6700000000", "400000"), futureValues: options.future ?? [] } }),
    dso_rules: contract({
      dso: DSO,
      svs: options.svs ?? [
        ["sv1::1220aa", {}],
        ["sv2::1220bb", {}],
        ["sv3::1220cc", {}],
      ],
    }),
    sv_node_states: [],
  };
}

const NOW = new Date("2026-12-02T12:00:00Z");

test("the fees in effect: the latest scheduled change whose time has passed, decimals without trailing zeros", () => {
  const read = decodeDsoTraffic(
    dsoInfo({
      future: [
        { _1: "2026-11-15T00:00:00Z", _2: fees("60.0000000000", 400000) },
        ["2026-12-01T00:00:00Z", fees("55.5", "350000")],
        { _1: "2027-01-01T00:00:00Z", _2: fees("70", "300000") },
      ],
    }),
    NOW,
    "test",
  );
  assert.deepEqual(read.fees, {
    burstAmount: 350_000,
    burstWindowSeconds: 1200,
    extraTrafficPrice: "55.5",
    readVsWriteScalingFactor: 4,
    minTopupAmount: 200_000,
    effectiveFrom: "2026-12-01T00:00:00Z",
  });
  assert.equal(read.dsoParty, DSO);
  assert.equal(read.svs, 3);
});

test("without a change that has passed, the initial value is in effect", () => {
  const read = decodeDsoTraffic(dsoInfo({ future: [{ _1: "2027-01-01T00:00:00Z", _2: fees("70", "300000") }] }), NOW, "test");
  assert.deepEqual(read.fees, {
    burstAmount: 400_000,
    burstWindowSeconds: 1200,
    extraTrafficPrice: "16.67",
    readVsWriteScalingFactor: 4,
    minTopupAmount: 200_000,
    effectiveFrom: null,
  });
});

test("the round: its number, the coin price, and the traffic price when it sets one", () => {
  assert.deepEqual(decodeDsoTraffic(dsoInfo(), NOW, "test").round, {
    number: 12345,
    amuletPrice: "0.005",
    trafficPrice: null,
    opensAt: "2026-12-02T10:00:00Z",
  });
  assert.equal(decodeDsoTraffic(dsoInfo({ trafficPrice: null }), NOW, "test").round.trafficPrice, null);
  assert.equal(decodeDsoTraffic(dsoInfo({ trafficPrice: "60.0000000000" }), NOW, "test").round.trafficPrice, "60");
  // The DSO rules' svs as an object counts the same.
  assert.equal(decodeDsoTraffic(dsoInfo({ svs: { "sv1::1220aa": {}, "sv2::1220bb": {} } }), NOW, "test").svs, 2);
});

test("a response not shaped as the OpenAPI says is a protocol error naming what is wrong", () => {
  const broken = dsoInfo();
  (broken.amulet_rules.contract.payload as { configSchedule: unknown }).configSchedule = { initialValue: { decentralizedSynchronizer: {} } };
  assert.throws(
    () => decodeDsoTraffic(broken, NOW, "GET /v1/dso"),
    (error: unknown) => error instanceof NodeError && error.reason === "protocol" && /fees/.test(error.message),
  );
  assert.throws(
    () => decodeDsoTraffic(dsoInfo({ svs: [] }), NOW, "GET /v1/dso"),
    (error: unknown) => error instanceof NodeError && /no SV/.test(error.message),
  );
});

test("one GET of /api/scan/v1/dso on the Scan named, written with or without /api/scan", async () => {
  assert.equal(scanApiBase("https://scan.example.org/"), "https://scan.example.org/api/scan");
  assert.equal(scanApiBase("https://scan.example.org/api/scan"), "https://scan.example.org/api/scan");
  const asked: { url: string; method: string | undefined }[] = [];
  const read = await readScanTraffic({
    scanUrl: "https://scan.example.org",
    now: NOW,
    fetch: async (url, init) => {
      asked.push({ url, method: init.method });
      return new Response(JSON.stringify(dsoInfo()), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(asked, [{ url: "https://scan.example.org/api/scan/v1/dso", method: "GET" }]);
  assert.equal(read.fees.extraTrafficPrice, "16.67");
});

test("a full DSO info URL is read as written, one GET, and decoded the same", async () => {
  const asked: string[] = [];
  const answer = async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(dsoInfo()), { status: 200, headers: { "content-type": "application/json" } });
  };
  for (const dsoUrl of ["https://docs.example.org/dso", "https://docs.example.org/a/b/dso/", "https://docs.example.org/"]) {
    const read = await readDsoTraffic({ dsoUrl, now: NOW, fetch: answer });
    assert.equal(read.round.number, 12345);
  }
  assert.deepEqual(asked, ["https://docs.example.org/dso", "https://docs.example.org/a/b/dso", "https://docs.example.org/"]);
  await assert.rejects(
    readDsoTraffic({ dsoUrl: "https://docs.example.org/dso", now: NOW, fetch: async () => new Response("<html></html>", { status: 200 }) }),
    (error: unknown) => error instanceof NodeError && error.reason === "protocol",
  );
});
