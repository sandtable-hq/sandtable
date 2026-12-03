// Experiment E23 (PLAN.md sections 17 and 18, milestone M5, phase T1): what the sequencer and the
// mediator say about a transaction's traffic, so T1 shows as exact only what is.
//
// Three hello Tokens, each submitted on bank-a by a user of its own:
//   one-party        issued by e23-<run>, hosted on bank-a alone, to itself
//   two-validators   issued by e23-<run> to bob, hosted on bank-b
//   multi-hosted     issued by e23-<run>-m, hosted on bank-a and on bank-b with Confirmation, to itself
// For each, the sequencer's summary at the transaction's record time, the mediator's verdict, and the
// hosting of each view's informees. Questions, one finding each:
//   parameters      the synchronizer's traffic parameters as its topology states them, and the
//                   protocol version its physical id names
//   one-party, two-validators, multi-hosted
//                   how many envelopes, which carry views, whether every view the mediator saw is on
//                   one envelope, whether they add up to paidTrafficCost, and whether each view
//                   envelope's cost has a size for its recipients: the participants that host the
//                   view's informees, or those and one more
//   other-envelopes what the envelopes without a view are: their costs next to the number of
//                   recipient participants and the mediator group's size
//   balances        how the members' traffic moved across the two-validators transaction: whether
//                   the submitting participant's last consumed cost is the paid cost, and what the
//                   confirming participant paid
//
// What it starts and changes: nothing beyond qual-a0. It allocates two parties, hosts one of them on
// bank-b too, makes one user, and creates three hello Tokens. About 3 minutes once qual-a0 is up.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e23-traffic.qual.ts
// or with the others: npm run a0 -- --only e23.
//
// Sources: the pinned protos for GetTrafficSummaries, TrafficControlState, Verdicts, and the
// synchronizer parameters; Canton's TrafficSummariesTest, which pairs summaries with verdicts by view
// hash; spike findings F27 and F28.
//
// Assumes, where nothing has checked it yet:
//   - a view's envelope goes to the participants that host its informees, and not to the mediator
//   - the mediator keeps its verdicts from the network's start, so one from a minute ago is there

import { after, before, test } from "node:test";
import type { AdminApi, MediatorVerdict, MemberTraffic, TrafficParameters, TrafficSummary } from "@sandtable/model";
import { protocolVersionOf, sizeOf } from "@sandtable/feature-traffic/shared";
import { adminApi } from "../../packages/canton-client/src/admin/index.ts";
import { microsToIso } from "../../packages/canton-client/src/admin/decode.ts";
import { definitionsLoader } from "../../packages/canton-client/src/admin/protos.ts";
import { protoFixtureDir } from "../../packages/canton-client/src/admin/test-server.ts";
import { channelPool } from "../../packages/canton-client/src/admin/transport.ts";
import { allocate, mappingOn, messageOf, openHosting, proposeUntil, userOn, UNITS, type HostingContext } from "./hosting-steps.ts";
import { createCommand, jsonOf, ledgerCall, ledgerErrorOf, submitForTransaction, type LedgerTarget } from "./ledger-wire.ts";
import { A0_TEMPLATES } from "./network.ts";
import { authorizeProposal, partyToParticipant } from "./topology-proposals.ts";

const run = Date.now().toString(36);
const EFFECT_MS = 30_000;

let ctx: HostingContext;
let sv: AdminApi;
let user: LedgerTarget;
const userId = `e23-${run}`;
const party = { single: "", multi: "", bob: "" };
const traced: Record<string, Traced> = {};
let parameters: TrafficParameters | null = null;
let protocolVersion: number | null = null;
let mediatorGroupSize = 0;
let balances: { before: MemberTraffic[]; after: MemberTraffic[] } | null = null;

interface Traced {
  label: string;
  updateId: string;
  recordTime: string;
  paid: number | null;
  summary: TrafficSummary | null;
  verdict: MediatorVerdict | null;
  // For each view: the participants that host its informees.
  recipients: Record<number, string[]>;
}

async function answer(question: string, asked: string, work: () => Promise<{ answer: string; evidence: unknown }>): Promise<void> {
  let found: { answer: string; evidence: unknown };
  try {
    found = await work();
  } catch (error) {
    await ctx?.net.record({ question, asked, answer: `Not answered: ${messageOf(error)}`, resolved: false });
    throw error;
  }
  await ctx.net.record({ question, asked, answer: found.answer, resolved: true, evidence: found.evidence });
}

// A time this many milliseconds earlier, to the microsecond.
function earlier(iso: string, ms: number): string {
  const [whole, fraction = "0"] = iso.replace(/Z$/, "").split(".");
  const micros = new Date(`${whole}Z`).getTime() * 1000 + Number(fraction.padEnd(6, "0").slice(0, 6));
  return microsToIso(micros - ms * 1000);
}

// submit-and-wait-for-transaction, keeping what T1 reads: the update id, the record time, and the
// paid traffic cost the submitter's view carries.
async function submitTraced(label: string, actAs: string, owner: string): Promise<Traced> {
  const answer = await ledgerCall(user, "/v2/commands/submit-and-wait-for-transaction", {
    body: submitForTransaction({
      commands: [createCommand(A0_TEMPLATES.token, { issuer: actAs, owner, description: `E23 ${label}` })],
      commandId: `e23-${run}-${label}`,
      actAs: [actAs],
      userId,
    }),
    timeoutMs: 120_000,
  });
  const transaction = (jsonOf(answer.text) as { transaction?: { updateId?: string; recordTime?: string; paidTrafficCost?: number | string } } | null)
    ?.transaction;
  if (answer.status !== 200 || transaction?.updateId === undefined || transaction.recordTime === undefined) {
    const error = ledgerErrorOf(jsonOf(answer.text));
    throw new Error(`${label} was not committed: ${error?.code ?? `HTTP ${answer.status}`} ${(error?.cause ?? answer.text).slice(0, 300)}`);
  }
  const paid = transaction.paidTrafficCost === undefined ? null : Number(transaction.paidTrafficCost);
  return { label, updateId: transaction.updateId, recordTime: transaction.recordTime, paid, summary: null, verdict: null, recipients: {} };
}

// The sequencer's summary and the mediator's verdict of a transaction, and each view's recipients.
async function examine(entry: Traced): Promise<void> {
  entry.summary = (await sv.sequencer.trafficSummaries([entry.recordTime]))[0] ?? null;
  const verdicts = await sv.mediator.verdicts({ after: earlier(entry.recordTime, 5000), limit: 500 });
  entry.verdict = verdicts.find((verdict) => verdict.updateId === entry.updateId) ?? null;
  for (const view of entry.verdict?.views ?? []) {
    const hosts = new Set<string>();
    for (const informee of view.informees) {
      const mapping = await mappingOn(ctx, UNITS.a, informee);
      for (const host of mapping?.participants ?? []) hosts.add(ctx.unitOf.get(host.participant) ?? host.participant);
    }
    entry.recipients[view.id] = [...hosts].sort();
  }
}

// What one transaction's envelopes say, in a line, and the evidence.
function envelopeAnswer(entry: Traced): { answer: string; evidence: unknown } {
  const summary = entry.summary;
  const verdict = entry.verdict;
  if (summary === null) return { answer: `The sequencer gave no summary at ${entry.recordTime}.`, evidence: { recordTime: entry.recordTime } };
  const factor = parameters?.readVsWriteScalingFactor ?? 0;
  const envelopes = summary.envelopes.map((envelope, index) => {
    const views = (verdict?.views ?? []).filter((view) => envelope.viewHashes.includes(view.hash));
    const hosts = [...new Set(views.flatMap((view) => entry.recipients[view.id] ?? []))];
    return {
      index,
      cost: envelope.cost,
      views: views.map((view) => view.id),
      unmatchedHashes: envelope.viewHashes.filter((hash) => !views.some((view) => view.hash === hash)),
      recipients: hosts,
      sizeForRecipients: views.length === 0 ? null : sizeOf(envelope.cost, hosts.length, factor),
      sizeForOneMore: views.length === 0 ? null : sizeOf(envelope.cost, hosts.length + 1, factor),
    };
  });
  const sum = summary.envelopes.reduce((total, envelope) => total + envelope.cost, 0) + (parameters?.baseEventCost ?? 0);
  const viewHashes = (verdict?.views ?? []).map((view) => view.hash);
  const onEnvelopes = summary.envelopes.flatMap((envelope) => envelope.viewHashes);
  const everyViewOnce = viewHashes.every((hash) => onEnvelopes.filter((on) => on === hash).length === 1);
  const withViews = envelopes.filter((envelope) => envelope.views.length > 0);
  const answer = [
    `${summary.envelopes.length} envelopes, ${withViews.length} with views, costing ${summary.envelopes.map((envelope) => envelope.cost).join(", ")}: ${sum} in all with the base event cost, against a paid cost of ${entry.paid ?? "not reported"} and the sequencer's total of ${summary.totalCost}.`,
    verdict === null
      ? "The mediator's verdict was not found."
      : `The mediator saw ${verdict.views.length} views; ${everyViewOnce ? "each is on exactly one envelope" : "not each is on exactly one envelope"}.`,
    ...withViews.map(
      (envelope) =>
        `Envelope ${envelope.index} (views ${envelope.views.join(", ")}) to ${envelope.recipients.join(", ") || "no host found"}: ${envelope.sizeForRecipients === null ? "no size" : `${envelope.sizeForRecipients} bytes`} for ${envelope.recipients.length} recipients, ${envelope.sizeForOneMore === null ? "no size" : `${envelope.sizeForOneMore} bytes`} for one more.`,
    ),
  ].join(" ");
  return { answer, evidence: { recordTime: entry.recordTime, paid: entry.paid, total: summary.totalCost, sum, everyViewOnce, envelopes } };
}

before(async () => {
  ctx = await openHosting("E23");
  sv = adminApi({
    unit: UNITS.sv,
    endpoints: (unit) => ctx.net.unit(unit).endpoints,
    transport: { definitions: definitionsLoader(await protoFixtureDir()), channels: channelPool({ idleMs: 1000 }), timeoutMs: 30_000, longTimeoutMs: 120_000 },
  });
  party.bob = (ctx.net.env.units.find((unit) => unit.id === UNITS.b)?.parties ?? {})["bob"] ?? "";
  if (party.bob === "") throw new Error("the hello seed's bob is not allocated on bank-b");
  party.single = await allocate(ctx, UNITS.a, `e23-${run}`);
  party.multi = await allocate(ctx, UNITS.a, `e23-${run}-m`);
  // The multi-hosted party: bank-a with Submission, bank-b with Confirmation, threshold 1, before it
  // has contracts. The owner proposes, then the new host.
  const current = await mappingOn(ctx, UNITS.a, party.multi);
  const request = authorizeProposal({
    mapping: partyToParticipant({
      party: party.multi,
      threshold: 1,
      hosts: [
        { participant: ctx.uid[UNITS.a]!, permission: "submission" },
        { participant: ctx.uid[UNITS.b]!, permission: "confirmation" },
      ],
    }),
    serial: (current?.serial ?? 0) + 1,
    store: ctx.store,
  });
  const hosted = await proposeUntil(
    ctx,
    [UNITS.a, UNITS.b],
    request,
    async () => (await mappingOn(ctx, UNITS.b, party.multi))?.participants.length === 2,
    EFFECT_MS,
  );
  if (!hosted.met) throw new Error(`${party.multi} did not become hosted on bank-b`);
  const made = await userOn(ctx, UNITS.a, userId, [`actAs:${party.single}`, `actAs:${party.multi}`]);
  if (made.refused !== null) throw new Error(`making ${userId}: ${made.refused}`);
  user = made.target;
});

after(async () => {
  await ctx?.net.close();
});

test("parameters: the synchronizer's traffic parameters and protocol version", async () => {
  await answer("parameters", "What traffic parameters does the synchronizer's topology state, and which protocol version does it run?", async () => {
    const store = (await sv.sequencer.topology.stores()).find((candidate) => candidate.kind === "synchronizer");
    if (store === undefined || store.kind !== "synchronizer") throw new Error("the SV's sequencer lists no synchronizer store");
    const rows = await sv.sequencer.topology.transactions({ store, mapping: "synchronizer-parameters" });
    const latest = rows.filter((row) => row.validUntil === null).at(-1);
    if (latest?.content.kind !== "synchronizer-parameters") throw new Error("no synchronizer parameters in effect");
    parameters = latest.content.traffic;
    protocolVersion = store.physical ? protocolVersionOf(store.synchronizerId) : null;
    const mediators = await sv.mediator.topology.transactions({ store, mapping: "mediator-state" });
    const group = mediators.filter((row) => row.validUntil === null).at(-1);
    mediatorGroupSize = group?.content.kind === "mediator-state" ? group.content.active.length + group.content.observers.length : 0;
    return {
      answer:
        parameters === null
          ? "The synchronizer has no traffic control."
          : `Free ${parameters.maxBaseTrafficAmount} bytes per ${parameters.baseAccumulationSeconds} s, factor ${parameters.readVsWriteScalingFactor}, base event cost ${parameters.baseEventCost}, confirmation responses ${parameters.freeConfirmationResponses ? "free" : "charged"}, limits ${parameters.enforceRateLimiting ? "enforced" : "not enforced"}. Protocol version ${protocolVersion ?? "not named by the store's id"}. Mediator group of ${mediatorGroupSize}.`,
      evidence: { parameters, protocolVersion, store, mediatorGroupSize },
    };
  });
});

test("one-party: a Token one party issues to itself, hosted on bank-a alone", async () => {
  await answer("one-party", "What are the envelopes of a transaction with one informee on one participant?", async () => {
    traced["one-party"] = await submitTraced("one-party", party.single, party.single);
    await examine(traced["one-party"]);
    return envelopeAnswer(traced["one-party"]);
  });
});

test("two-validators: a Token issued on bank-a to bob on bank-b", async () => {
  await answer(
    "two-validators",
    "What are the envelopes of a transaction whose informees are on two participants, and how did the members' traffic move?",
    async () => {
      const before = await sv.sequencer.membersTraffic();
      traced["two-validators"] = await submitTraced("two-validators", party.single, party.bob);
      await examine(traced["two-validators"]);
      // Long enough for bank-b's confirmation response to be sequenced.
      await new Promise((resolve) => setTimeout(resolve, 3000));
      balances = { before, after: await sv.sequencer.membersTraffic() };
      return envelopeAnswer(traced["two-validators"]);
    },
  );
});

test("multi-hosted: a Token of a party hosted on bank-a and, with Confirmation, on bank-b", async () => {
  await answer("multi-hosted", "What are the envelopes of a transaction of a party hosted on two participants?", async () => {
    traced["multi-hosted"] = await submitTraced("multi-hosted", party.multi, party.multi);
    await examine(traced["multi-hosted"]);
    return envelopeAnswer(traced["multi-hosted"]);
  });
});

test("other-envelopes: the envelopes that carry no view", async () => {
  await answer("other-envelopes", "What are the envelopes without a view: how many, and what do they cost next to the recipients?", async () => {
    const rows = Object.values(traced).map((entry) => {
      const others = (entry.summary?.envelopes ?? []).filter((envelope) => envelope.viewHashes.length === 0).map((envelope) => envelope.cost);
      const participants = [...new Set(Object.values(entry.recipients).flat())];
      return { transaction: entry.label, others, recipientParticipants: participants.length, mediatorGroupSize };
    });
    return {
      answer: rows
        .map(
          (row) =>
            `${row.transaction}: ${row.others.length} without a view, costing ${row.others.join(", ") || "nothing"}, with ${row.recipientParticipants} recipient participants`,
        )
        .join("; ")
        .concat(`. The mediator group has ${mediatorGroupSize}.`),
      evidence: rows,
    };
  });
});

test("balances: the members' traffic across the two-validators transaction", async () => {
  await answer("balances", "Is the submitting participant's last consumed cost the paid cost, and what did the confirming participant pay?", async () => {
    const entry = traced["two-validators"];
    if (balances === null || entry === undefined) throw new Error("the two-validators transaction did not run");
    const of = (list: readonly MemberTraffic[], unit: string) => list.find((member) => member.member.endsWith(ctx.uid[unit] ?? "~"));
    const lines = [UNITS.a, UNITS.b].map((unit) => {
      const was = of(balances!.before, unit);
      const now = of(balances!.after, unit);
      if (was === undefined || now === undefined) return { unit, seen: false };
      return {
        unit,
        seen: true,
        at: now.at,
        lastConsumedCost: now.lastConsumedCost,
        baseRemainderChange: now.baseTrafficRemainder - was.baseTrafficRemainder,
        extraConsumedChange: now.extraTrafficConsumed - was.extraTrafficConsumed,
      };
    });
    const submitter = lines.find((line) => line.unit === UNITS.a);
    const confirmer = lines.find((line) => line.unit === UNITS.b);
    const submitterLine =
      submitter === undefined || !submitter.seen
        ? "bank-a's participant was not in the sequencer's list."
        : `bank-a's participant: last consumed ${submitter.lastConsumedCost} at ${submitter.at}${submitter.at === entry.recordTime ? ", the transaction's record time" : ", not the record time, so it sent something later"}, against a paid cost of ${entry.paid ?? "not reported"}.`;
    const confirmerLine =
      confirmer === undefined || !confirmer.seen
        ? "bank-b's participant was not in the sequencer's list."
        : `bank-b's participant: last consumed ${confirmer.lastConsumedCost} at ${confirmer.at}, base remainder changed by ${confirmer.baseRemainderChange}, extra consumed by ${confirmer.extraConsumedChange}.`;
    return { answer: `${submitterLine} ${confirmerLine}`, evidence: { recordTime: entry.recordTime, paid: entry.paid, lines } };
  });
});
