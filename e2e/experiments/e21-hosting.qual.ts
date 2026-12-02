// Experiment E21 (PLAN.md section 18, milestone B, phase B0): one party hosted on three participants
// with different permissions. It settles what B1's seed steps and checks do.
//
// A new party, e21-<run>, is allocated on bank-a, which owns it and hosts it with Submission. Then
// it is hosted on bank-b with Confirmation and on the SV's participant with Observation, threshold
// 1, by proposing the same PartyToParticipant mapping on each participant in turn. Questions, one
// finding each:
//   signatures            whose signatures hosting on a new participant takes: the owner's alone,
//                         or each new host's too
//   package               what happens when a host has not vetted the package of a contract the party
//                         is a stakeholder of: the SV's participant has no hello DAR until this asks
//   views                 which participants hold the party's transaction once each host has the DAR
//   confirming-submits    whether a user on the Confirmation host can be given actAs the party, and
//                         whether its submission is refused
//   threshold-2-submits   with threshold 2, whether the owner can still submit as the party
//                         (docs: DECENTRALIZED_PARTY_CANNOT_SUBMIT), and who signs the change
//   unreachable           a threshold of 3 with two hosts that confirm: refused, and with which code
//
// What it starts and changes: nothing beyond qual-a0. It allocates one party, makes two users, uploads
// and vets the hello DAR on the SV's participant, and creates hello Tokens issued by the new party to
// alice. The party is left hosted on the three participants with threshold 1. About 3 minutes once
// qual-a0 is up.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e21-hosting.qual.ts
// or with the others: npm run qualify -- experiments.
//
// Sources: docs.canton.network's party management page (multi-hosting a local party: the owner and
// the new host each issue the same PartyToParticipant transaction; packages are vetted on the new
// host first), its error codes page (DECENTRALIZED_PARTY_CANNOT_SUBMIT), the Canton 3.7.3 release
// notes (TOPOLOGY_CONFIRMING_THRESHOLD_CANNOT_BE_REACHED), and the pinned protos for Authorize and
// PartyToParticipant.
//
// Assumes, where nothing has checked it yet:
//   - proposing an identical mapping with the same serial on each participant adds signatures to
//     one transaction, as the docs' console procedure does; if the node refuses the second
//     proposal, the signatures finding says so
//   - a mapping takes effect on every participant within 30 seconds of its last signature

import { after, before, test } from "node:test";
import { A0_TEMPLATES } from "./network.ts";
import {
  authorizeLine,
  allocate,
  mappingOn,
  messageOf,
  openHosting,
  outcomeLine,
  proposeUntil,
  seenBy,
  submit,
  uploadHelloDar,
  userOn,
  waitFor,
  UNITS,
  type HostingContext,
  type Mapping,
} from "./hosting-steps.ts";
import { authorizeProposal, hostingLine, partyToParticipant, type Host } from "./topology-proposals.ts";
import { createCommand, directTarget } from "./ledger-wire.ts";

const run = Date.now().toString(36);
const SETTLE_MS = 8_000;
const EFFECT_MS = 30_000;

let ctx: HostingContext;
let party = "";
let alice = "";
let current: Mapping | null = null;
let tokenUpdate: string | null = null;
const actors = { owner: `e21-${run}-owner`, confirmer: `e21-${run}-confirmer` };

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

const hosts = (threshold: number): { threshold: number; hosts: Host[] } => ({
  threshold,
  hosts: [
    { participant: ctx.uid[UNITS.a]!, permission: "submission" },
    { participant: ctx.uid[UNITS.b]!, permission: "confirmation" },
    { participant: ctx.uid[UNITS.sv]!, permission: "observation" },
  ],
});

// Whether every participant reads the mapping with this threshold and three hosts.
const effective = (threshold: number) => async (): Promise<boolean> => {
  for (const unit of Object.values(UNITS)) {
    const mapping = await mappingOn(ctx, unit, party);
    if (mapping?.threshold !== threshold || mapping.participants.length !== 3) return false;
  }
  return true;
};

const describe = (mapping: Mapping | null): string => (mapping === null ? "no mapping" : hostingLine(mapping, ctx.unitOf));

before(async () => {
  ctx = await openHosting("E21");
  alice = (ctx.net.env.units.find((unit) => unit.id === UNITS.a)?.parties ?? {})["alice"] ?? "";
  if (alice === "") throw new Error("the hello seed's alice is not allocated on bank-a");
  party = await allocate(ctx, UNITS.a, `e21-${run}`);
  current = await mappingOn(ctx, UNITS.a, party);
});

after(async () => {
  await ctx?.net.close();
});

test("signatures: hosting on new participants takes whose signatures", async () => {
  await answer(
    "signatures",
    "Whose signatures does hosting an existing party on two more participants take: the owner's alone, or each new host's too?",
    async () => {
      const before = describe(current);
      const request = authorizeProposal({ mapping: partyToParticipant({ party, ...hosts(1) }), serial: (current?.serial ?? 1) + 1, store: ctx.store });
      const result = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], request, effective(1), SETTLE_MS);
      // After the last signature, it may still take a moment to be in effect everywhere.
      const settled = result.met ? result : { ...result, met: (await waitFor(effective(1), (value) => value, EFFECT_MS)).met };
      current = await mappingOn(ctx, UNITS.a, party);
      const needed = result.signedOn.join(", ");
      return {
        answer: settled.met
          ? `It took the same proposal on ${needed} (${authorizeLine(result.outcomes)}), ${result.ms} ms in all. Before: ${before}. After: ${describe(current)}.`
          : `Not in effect after proposals on ${needed} (${authorizeLine(result.outcomes)}). Read on bank-a: ${describe(current)}.`,
        evidence: { signedOn: result.signedOn, outcomes: result.outcomes, ms: result.ms, serial: current?.serial ?? null },
      };
    },
  );
});

test("package: a host without the package", async () => {
  await answer("package", "What happens when a host has not vetted the package of a contract the party is a stakeholder of, and once it has?", async () => {
    const owner = await userOn(ctx, UNITS.a, actors.owner, [`actAs:${party}`]);
    if (owner.refused !== null) throw new Error(`making ${actors.owner}: ${owner.refused}`);
    const token = (n: number) => [createCommand(A0_TEMPLATES.token, { issuer: party, owner: alice, description: `E21 token ${n}` })];
    const first = await submit(owner.target, actors.owner, [party], token(1), `e21-${run}-token-1`);
    const upload = await uploadHelloDar(ctx, UNITS.sv);
    const second = first.ok ? first : await submit(owner.target, actors.owner, [party], token(2), `e21-${run}-token-2`);
    if (second.ok) tokenUpdate = second.updateId;
    return {
      answer: first.ok
        ? `The first create committed before the SV's participant was given the DAR, so it already had the package (from an earlier run, or the network). Upload: ${upload.detail}.`
        : `Before the SV's participant had the DAR: ${outcomeLine(first)}. After uploading and vetting it there (${upload.detail}): ${outcomeLine(second)}.`,
      evidence: { first: first.ok ? "committed" : { code: first.code, status: first.status }, upload, second: second.ok ? "committed" : { code: second.code } },
    };
  });
});

test("views: which participants hold the transaction", async () => {
  await answer("views", "Which participants hold the party's transaction once each host has the package?", async () => {
    if (tokenUpdate === null) throw new Error("no Token was created, so there is no transaction to look for");
    const seen = await seenBy(ctx, tokenUpdate);
    return {
      answer: `Read by Sandtable's reader on each participant: ${Object.entries(seen)
        .map(([unit, what]) => `${unit} ${what}`)
        .join(", ")}.`,
      evidence: seen,
    };
  });
});

test("confirming-submits: the Confirmation host", async () => {
  await answer("confirming-submits", "Can a user on the Confirmation host be given actAs the party, and is its submission refused?", async () => {
    const confirmer = await userOn(ctx, UNITS.b, actors.confirmer, [`actAs:${party}`]);
    if (confirmer.refused !== null)
      return { answer: `Making a user with actAs the party on bank-b was refused: ${confirmer.refused}`, evidence: { refused: confirmer.refused } };
    const outcome = await submit(
      confirmer.target,
      actors.confirmer,
      [party],
      [createCommand(A0_TEMPLATES.token, { issuer: party, owner: alice, description: "E21 from the Confirmation host" })],
      `e21-${run}-confirmer`,
    );
    return {
      answer: `The user was made with actAs the party on bank-b. Its submission: ${outcomeLine(outcome)}.`,
      evidence: outcome.ok ? { submitted: "committed" } : { code: outcome.code, status: outcome.status },
    };
  });
});

test("threshold-2-submits: threshold 2 and the owner's submission", async () => {
  await answer("threshold-2-submits", "With threshold 2, can the owner still submit as the party, and whose signatures does the change take?", async () => {
    const raise = authorizeProposal({ mapping: partyToParticipant({ party, ...hosts(2) }), serial: (current?.serial ?? 2) + 1, store: ctx.store });
    const raised = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], raise, effective(2), SETTLE_MS);
    current = await mappingOn(ctx, UNITS.a, party);
    const owner = directTarget(ctx.net.endpoint(UNITS.a, "json-api").address, await ctx.net.token(actors.owner, UNITS.a));
    const outcome = raised.met
      ? await submit(
          owner,
          actors.owner,
          [party],
          [createCommand(A0_TEMPLATES.token, { issuer: party, owner: alice, description: "E21 at threshold 2" })],
          `e21-${run}-t2`,
        )
      : null;
    // Back to threshold 1, so the party is left as E21 made it.
    const lower = authorizeProposal({ mapping: partyToParticipant({ party, ...hosts(1) }), serial: (current?.serial ?? 3) + 1, store: ctx.store });
    const lowered = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], lower, effective(1), SETTLE_MS);
    current = await mappingOn(ctx, UNITS.a, party);
    return {
      answer: raised.met
        ? `Raising the threshold to 2 took proposals on ${raised.signedOn.join(", ")} (${authorizeLine(raised.outcomes)}). The owner's submission at threshold 2: ${outcomeLine(outcome!)}. Lowering it back took ${lowered.signedOn.join(", ")}${lowered.met ? "" : ", and did not take effect"}.`
        : `The threshold did not reach 2 after proposals on ${raised.signedOn.join(", ")} (${authorizeLine(raised.outcomes)}).`,
      evidence: {
        raised: { signedOn: raised.signedOn, met: raised.met },
        submitted: outcome === null ? null : outcome.ok ? "committed" : { code: outcome.code },
        lowered: { signedOn: lowered.signedOn, met: lowered.met },
        now: describe(current),
      },
    };
  });
});

test("unreachable: a threshold the hosts cannot reach", async () => {
  await answer("unreachable", "Is a threshold of 3, with two hosts that confirm, refused, and with which code?", async () => {
    const request = authorizeProposal({ mapping: partyToParticipant({ party, ...hosts(3) }), serial: (current?.serial ?? 4) + 1, store: ctx.store });
    const outcome = await ctx.wire.authorize(UNITS.a, request);
    return {
      answer: outcome.ok
        ? `bank-a signed the proposal${outcome.proposal ? ", as a proposal" : ""}: it was not refused when proposed. Now: ${describe(await mappingOn(ctx, UNITS.a, party))}.`
        : `Refused on bank-a: ${outcome.code ?? outcome.status}, ${outcome.details.slice(0, 200)}.`,
      evidence: outcome.ok ? { signed: true, proposal: outcome.proposal } : { code: outcome.code, status: outcome.status },
    };
  });
});
