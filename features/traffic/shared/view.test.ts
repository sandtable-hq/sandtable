// The traffic feature's pure logic: explaining envelopes, members, times, and addresses.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { MediatorVerdict, TrafficSummary } from "@sandtable/model";
import type { MemberPoint, TrafficParametersView } from "./types.ts";
import {
  addInterval,
  addSample,
  intervalOf,
  microsOf,
  refillBetween,
  summarizeIntervals,
  transactionsBySubmitter,
  bytes,
  describeAllowance,
  envelopeLabel,
  explainTransaction,
  historyOf,
  memberKind,
  membersView,
  memberUid,
  parseTransactionPath,
  timeBefore,
  transactionPath,
  trafficKeys,
} from "./view.ts";

const PARAMETERS: TrafficParametersView = {
  synchronizerId: "global-domain::1220e1ae::37-0",
  protocolVersion: 37,
  parameters: {
    maxBaseTrafficAmount: 400_000,
    baseAccumulationSeconds: 1200,
    readVsWriteScalingFactor: 4,
    baseEventCost: 0,
    freeConfirmationResponses: true,
    enforceRateLimiting: true,
  },
  validFrom: "2026-12-02T20:00:00.000000Z",
  readAt: "2026-12-02T21:30:00.000Z",
  unknown: null,
};

// E23's multi-hosted transaction (spike F32): one view, on a party hosted on bank-a and bank-b.
const SUMMARY: TrafficSummary = {
  sequencingTime: "2026-12-02T21:27:55.531907Z",
  totalCost: 2849,
  envelopes: [
    { cost: 970, viewHashes: [] },
    { cost: 146, viewHashes: [] },
    { cost: 1733, viewHashes: ["1220a0"] },
  ],
};

const VERDICT: MediatorVerdict = {
  updateId: "1220up",
  recordTime: SUMMARY.sequencingTime,
  finalizationTime: SUMMARY.sequencingTime,
  result: "accepted",
  submittingParticipant: "bank-a::1220aa",
  submittingParties: ["treasury::1220aa"],
  mediatorGroup: 0,
  views: [{ id: 0, hash: "1220a0", informees: ["treasury::1220aa"], confirmingParties: [], subViews: [] }],
  rootViews: [0],
};

const UNITS: Record<string, string> = { "bank-a::1220aa": "bank-a", "bank-b::1220bb": "bank-b" };

function explain(overrides: Partial<Parameters<typeof explainTransaction>[0]> = {}) {
  return explainTransaction({
    updateId: "1220up",
    unit: "bank-a",
    recordTime: SUMMARY.sequencingTime,
    summary: SUMMARY,
    verdict: VERDICT,
    hostsOf: (party) => (party === "treasury::1220aa" ? ["bank-a::1220aa", "bank-b::1220bb"] : null),
    unitOf: (uid) => UNITS[uid] ?? null,
    parameters: PARAMETERS,
    unknowns: [],
    ...overrides,
  });
}

test("a view envelope goes to the hosts of its informees, and its cost splits into the size and the read cost", () => {
  const traffic = explain();
  assert.deepEqual(traffic.checks, { addsUp: true, everyViewOnce: true, sizesFit: true });
  const view = traffic.envelopes[2];
  assert.deepEqual(view?.recipients, { participants: ["bank-a::1220aa", "bank-b::1220bb"], units: ["bank-a", "bank-b"] });
  assert.deepEqual([view?.size, view?.writeCost, view?.readCost], [1732, 1732, 1]);
  assert.deepEqual(traffic.submittingParticipant, { participant: "bank-a::1220aa", unit: "bank-a" });
  assert.equal(envelopeLabel(traffic.envelopes[0]!), "Without a view");
  assert.equal(envelopeLabel(view!), "View 0");
});

test("a party whose hosting cannot be read leaves its envelope's recipients unknown, and says so", () => {
  const traffic = explain({ hostsOf: () => null });
  assert.equal(traffic.envelopes[2]?.recipients, null);
  assert.equal(traffic.checks.sizesFit, null);
  assert.match(traffic.unknowns.join(" "), /hosting of treasury::1220aa could not be read/);
});

test("a cost no size gives for the recipients fails the check; envelopes that do not add up fail theirs", () => {
  // At factor 4 and 10 recipients, nothing costs 250 bytes.
  const tenHosts = Array.from({ length: 10 }, (_, index) => `p${index}::1220`);
  const odd = explain({
    summary: { ...SUMMARY, totalCost: 1366, envelopes: [...SUMMARY.envelopes.slice(0, 2), { cost: 250, viewHashes: ["1220a0"] }] },
    hostsOf: () => tenHosts,
  });
  assert.equal(odd.envelopes[2]?.size, null);
  assert.equal(odd.checks.sizesFit, false);
  assert.equal(odd.checks.addsUp, true);
  assert.equal(explain({ summary: { ...SUMMARY, totalCost: 3000 } }).checks.addsUp, false);
});

test("without a verdict, a view hash on an envelope is unnamed and nothing is checked against views", () => {
  const traffic = explain({ verdict: null, unknowns: ["the mediator gave no verdict"] });
  assert.deepEqual(traffic.envelopes[2]?.unknownViewHashes, ["1220a0"]);
  assert.equal(envelopeLabel(traffic.envelopes[2]!), "Views the mediator did not name");
  assert.deepEqual(traffic.checks, { addsUp: true, everyViewOnce: null, sizesFit: null });
  assert.equal(traffic.submittingParticipant, null);
  assert.deepEqual(traffic.unknowns, ["the mediator gave no verdict"]);
});

test("members: kind from the code, uid without it, the SV's sequencer and mediator on its unit, unlimited named", () => {
  assert.equal(memberKind("PAR::bank-a::1220aa"), "participant");
  assert.equal(memberKind("MED::mediator::1220"), "mediator");
  assert.equal(memberKind("SEQ::sequencer::1220"), "sequencer");
  assert.equal(memberKind("XYZ::other"), "other");
  assert.equal(memberUid("PAR::bank-a::1220aa"), "bank-a::1220aa");
  const at = "2026-12-02T21:27:50.038581Z";
  const state = { extraTrafficPurchased: 0, extraTrafficConsumed: 0, baseTrafficRemainder: 400_000, lastConsumedCost: 0, at, serial: null };
  const view = membersView(
    [
      { member: "MED::mediator::1220", ...state, extraTrafficPurchased: Number.MAX_SAFE_INTEGER },
      { member: "PAR::stranger::1220ff", ...state },
      { member: "PAR::bank-a::1220aa", ...state },
    ],
    (uid) => UNITS[uid] ?? null,
    "global",
  );
  assert.deepEqual(
    view.map((member) => [member.member, member.unit, member.unlimited]),
    [
      ["PAR::bank-a::1220aa", "bank-a", false],
      ["PAR::stranger::1220ff", null, false],
      ["MED::mediator::1220", "global", true],
    ],
  );
});

test("history keeps one point per time, the newest few per member", () => {
  const history = new Map<string, MemberPoint[]>();
  const state = (at: string, base: number) => ({
    member: "PAR::a",
    extraTrafficPurchased: 0,
    extraTrafficConsumed: 0,
    baseTrafficRemainder: base,
    lastConsumedCost: 0,
    at,
    serial: null,
  });
  addSample(history, [state("t1", 1)], 2);
  addSample(history, [state("t1", 1)], 2);
  addSample(history, [state("t2", 2)], 2);
  addSample(history, [state("t3", 3)], 2);
  assert.deepEqual(
    historyOf(history).map((entry) => entry.points.map((point) => [point.at, point.baseTrafficRemainder])),
    [
      [
        ["t2", 2],
        ["t3", 3],
      ],
    ],
  );
});

test("times step back to the microsecond, across a second", () => {
  assert.equal(timeBefore("2026-12-02T21:27:55.531907Z", 1), "2026-12-02T21:27:55.531906Z");
  assert.equal(timeBefore("2026-12-02T21:27:55Z", 1), "2026-12-02T21:27:54.999999Z");
  assert.equal(timeBefore("2026-12-02T21:27:55.5Z", 500_000), "2026-12-02T21:27:55.000000Z");
  assert.throws(() => timeBefore("yesterday", 1), /not an RFC 3339 time/);
});

test("addresses: a transaction's traffic by update id and unit", () => {
  const path = transactionPath("1220ab/cd", "bank-a");
  assert.equal(path, "/transactions/1220ab%2Fcd?unit=bank-a");
  assert.deepEqual(parseTransactionPath("/transactions/1220ab%2Fcd", "?unit=bank-a"), { updateId: "1220ab/cd", unit: "bank-a" });
  assert.deepEqual(parseTransactionPath("/transactions/1220ab/", ""), { updateId: "1220ab", unit: null });
  assert.equal(parseTransactionPath("/", ""), null);
  assert.notEqual(trafficKeys.transaction("1220ab", null), trafficKeys.transaction("1220ab", "bank-a"));
});

test("words: bytes and the free allowance", () => {
  assert.equal(bytes(1), "1 byte");
  assert.equal(bytes(2973), "2,973 bytes");
  assert.equal(describeAllowance(PARAMETERS.parameters!), "400,000 bytes per 20 minutes");
  assert.equal(describeAllowance({ ...PARAMETERS.parameters!, baseAccumulationSeconds: 90 }), "400,000 bytes per 90 s");
});

test("the free allowance refills at its rate, rounded down, and never for time going back", () => {
  const traffic = PARAMETERS.parameters!;
  assert.equal(refillBetween(traffic, "2026-12-02T21:30:00Z", "2026-12-02T21:30:30Z"), 10_000);
  // One byte every 3 ms.
  assert.equal(refillBetween(traffic, "2026-12-02T21:30:00Z", "2026-12-02T21:30:00.003000Z"), 1);
  assert.equal(refillBetween(traffic, "2026-12-02T21:30:00Z", "2026-12-02T21:30:00.002999Z"), 0);
  assert.equal(refillBetween(traffic, "2026-12-02T21:30:30Z", "2026-12-02T21:30:00Z"), 0);
  assert.equal(microsOf("2026-12-02T21:30:00.000001Z") - microsOf("2026-12-02T21:30:00Z"), 1);
});

test("an interval's spending is known only while the allowance cannot have been full", () => {
  const traffic = PARAMETERS.parameters!;
  const point = (at: string, base: number, extra = 0): MemberPoint => ({
    at,
    baseTrafficRemainder: base,
    extraTrafficPurchased: 0,
    extraTrafficConsumed: extra,
  });
  const t0 = "2026-12-02T21:30:00.000000Z";
  const t1 = "2026-12-02T21:30:30.000000Z";
  // 300,000 left, 10,000 refilled, 306,627 left: 3,373 spent, 2,973 of it a transaction's.
  assert.deepEqual(intervalOf(point(t0, 300_000), point(t1, 306_627), traffic, { count: 1, bytes: 2973 }, null), {
    from: t0,
    to: t1,
    spent: 3373,
    transactions: 1,
    transactionBytes: 2973,
    unattributed: 400,
    incomplete: null,
  });
  // Exactly at the cap is still known; past it is not.
  assert.equal(intervalOf(point(t0, 390_000), point(t1, 400_000), traffic, { count: 0, bytes: 0 }, null).spent, 0);
  assert.equal(intervalOf(point(t0, 390_001), point(t1, 400_000), traffic, { count: 0, bytes: 0 }, null).spent, null);
  // Bought traffic used counts too.
  assert.equal(intervalOf(point(t0, 0, 100), point(t1, 0, 9_100), traffic, { count: 0, bytes: 0 }, null).spent, 19_000);
  // Transactions not all counted: the spending stands, the rest is unknown.
  const partial = intervalOf(point(t0, 300_000), point(t1, 306_627), traffic, { count: 0, bytes: 0 }, "too many");
  assert.deepEqual([partial.spent, partial.unattributed, partial.incomplete], [3373, null, "too many"]);
});

test("transactions are counted for the participant that submitted them, at the sequencer's charge", () => {
  const verdict = (recordTime: string, participant: string): MediatorVerdict => ({ ...VERDICT, recordTime, submittingParticipant: participant });
  const { byParticipant, missing } = transactionsBySubmitter(
    [verdict("t1", "bank-a::1220aa"), verdict("t2", "PAR::bank-a::1220aa"), verdict("t3", "bank-b::1220bb"), verdict("t4", "bank-b::1220bb")],
    [
      { sequencingTime: "t1", totalCost: 100, envelopes: [] },
      { sequencingTime: "t2", totalCost: 200, envelopes: [] },
      { sequencingTime: "t3", totalCost: 50, envelopes: [] },
    ],
  );
  assert.deepEqual(Object.fromEntries(byParticipant), { "bank-a::1220aa": { count: 2, bytes: 300 }, "bank-b::1220bb": { count: 1, bytes: 50 } });
  assert.equal(missing, 1);
});

test("over a member's intervals: the unattributed rate over the time it is known", () => {
  const intervals = new Map();
  const interval = (from: string, to: string, spent: number | null, bytes: number) => ({
    from,
    to,
    spent,
    transactions: bytes === 0 ? 0 : 1,
    transactionBytes: bytes,
    unattributed: spent === null ? null : spent - bytes,
    incomplete: null,
  });
  addInterval(intervals, "PAR::a", interval("2026-12-02T21:30:00Z", "2026-12-02T21:30:30Z", 3373, 2973), 10);
  addInterval(intervals, "PAR::a", interval("2026-12-02T21:30:30Z", "2026-12-02T21:31:00Z", null, 0), 10);
  addInterval(intervals, "PAR::a", interval("2026-12-02T21:31:00Z", "2026-12-02T21:31:30Z", 600, 0), 10);
  const summary = summarizeIntervals(intervals.get("PAR::a"));
  assert.deepEqual(summary, { knownSeconds: 60, totalSeconds: 90, spent: 3973, transactionBytes: 2973, unattributed: 1000, perMinute: 1000 });
  assert.equal(summarizeIntervals([]).perMinute, null);
});

test("a participant's admin party, whose id is the participant's uid, is hosted by that participant", () => {
  // The traffic suite's first run: the mediator named bank-a's admin party among the view's
  // informees, and it has no party-to-participant mapping.
  const traffic = explain({
    verdict: { ...VERDICT, views: [{ ...VERDICT.views[0]!, informees: ["treasury::1220aa", "bank-a::1220aa"] }] },
    hostsOf: (party) => (party === "treasury::1220aa" ? ["bank-a::1220aa", "bank-b::1220bb"] : null),
  });
  assert.deepEqual(traffic.envelopes[2]?.recipients?.units, ["bank-a", "bank-b"]);
  assert.deepEqual(traffic.checks, { addsUp: true, everyViewOnce: true, sizesFit: true });
  assert.deepEqual(traffic.unknowns, []);
  // A party that is no participant's uid and has no mapping stays unknown.
  assert.match(explain({ hostsOf: () => null }).unknowns.join(" "), /could not be read/);
});
