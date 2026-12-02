// Experiment E22 (PLAN.md section 18, milestone B, phase B0): a decentralized namespace owned by
// the network's three participants, and a party in it whose confirmations need two of its three
// hosts. It settles what B2's seed steps do, and whether owners need namespace keys of their own.
//
// The owners are the participants' own namespaces: bank-a's, bank-b's, and the SV's. The namespace's
// id is computed from them as the docs describe. Questions, one finding each:
//   definition       whether each owner proposing the same DecentralizedNamespaceDefinition, signed
//                    with its participant's own namespace key, defines the namespace; whether it
//                    takes all three; whether the node's id matches the computed one
//   party            whose signatures hosting a party in the namespace takes: bank-a with
//                    Submission, bank-b and the SV with Confirmation, threshold 1
//   issue            the party, at threshold 1, issues a hello Token to alice from bank-a
//   raise            every host to Confirmation and the threshold to 2: whose signatures it takes
//   confirm          alice offers the Token to bob and bob accepts: each needs the party's
//                    confirmation, now from two of its three hosts
//   submit           whether a user with actAs the party can still submit as it
//
// What it starts and changes: nothing beyond qual-a0. It defines one decentralized namespace, which a
// later run finds and reuses because the same owners give the same id, allocates one party in it per
// run, makes one user on bank-a, uploads and vets the hello DAR on the SV's participant, and creates
// hello Tokens. About 3 minutes once qual-a0 is up.
//
// Run alone: SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e22-namespace.qual.ts
// or with the others: npm run qualify -- experiments.
//
// Sources: docs.canton.network's party management page ("Setup a decentralized party", whose owners
// use keys generated for it, and "Decentralized namespace computation"), and the pinned protos for
// Authorize, DecentralizedNamespaceDefinition, and PartyToParticipant.
//
// Assumes, where nothing has checked it yet:
//   - a participant signs for a decentralized namespace that names its own namespace as an owner
//     with its own namespace key, picked by the node when Authorize names no key; if not, the
//     definition finding says the node refused, and B2 generates namespace keys as the docs do

import { after, before, test } from "node:test";
import { A0_TEMPLATES, A0_USERS } from "./network.ts";
import {
  authorizeLine,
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
} from "./hosting-steps.ts";
import { createCommand, directTarget, exerciseCommand } from "./ledger-wire.ts";
import {
  authorizeProposal,
  decentralizedNamespaceDefinition,
  decentralizedNamespaceOf,
  hostingLine,
  namespaceOf,
  partyToParticipant,
  type Host,
} from "./topology-proposals.ts";

const run = Date.now().toString(36);
const SETTLE_MS = 8_000;
const EFFECT_MS = 30_000;
const actor = `e22-${run}-actor`;

let ctx: HostingContext;
let owners: string[] = [];
let namespace = "";
let party = "";
const parties = { alice: "", bob: "" };
let token: string | null = null;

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

const hosts = (threshold: number, owner: "submission" | "confirmation"): { threshold: number; hosts: Host[] } => ({
  threshold,
  hosts: [
    { participant: ctx.uid[UNITS.a]!, permission: owner },
    { participant: ctx.uid[UNITS.b]!, permission: "confirmation" },
    { participant: ctx.uid[UNITS.sv]!, permission: "confirmation" },
  ],
});

const effective = (threshold: number, owner: string) => async (): Promise<boolean> => {
  for (const unit of Object.values(UNITS)) {
    const mapping = await mappingOn(ctx, unit, party);
    const first = mapping?.participants.find((host) => host.participant === ctx.uid[UNITS.a]);
    if (mapping?.threshold !== threshold || mapping.participants.length !== 3 || first?.permission !== owner) return false;
  }
  return true;
};

const defined = async (): Promise<boolean> => (await ctx.wire.decentralizedNamespaces(UNITS.a, ctx.store, namespace)).length > 0;

before(async () => {
  ctx = await openHosting("E22");
  const partyOf = (unit: string, alias: string): string => (ctx.net.env.units.find((item) => item.id === unit)?.parties ?? {})[alias] ?? "";
  parties.alice = partyOf(UNITS.a, "alice");
  parties.bob = partyOf(UNITS.b, "bob");
  if (parties.alice === "" || parties.bob === "") throw new Error(`the hello seed's parties are not all allocated: ${JSON.stringify(parties)}`);
  owners = Object.values(UNITS).map((unit) => namespaceOf(ctx.uid[unit]!));
  namespace = decentralizedNamespaceOf(owners);
  party = `e22-${run}::${namespace}`;
});

after(async () => {
  await ctx?.net.close();
});

test("definition: the three participants' namespaces define one", async () => {
  await answer(
    "definition",
    "Does each owner proposing the same definition, signed with its participant's own namespace key, define the namespace, does it take all three, and does the node's id match the computed one?",
    async () => {
      if (await defined()) {
        const listed = await ctx.wire.decentralizedNamespaces(UNITS.a, ctx.store, namespace);
        return {
          answer: `It was already defined, by an earlier run: the same owners give the same id. Listed on bank-a: threshold ${listed[0]?.threshold}, ${listed[0]?.owners.length} owners, id ${listed[0]?.namespace === namespace ? "as computed" : "different from the computed one"}.`,
          evidence: { existed: true, listed },
        };
      }
      const request = authorizeProposal({ mapping: decentralizedNamespaceDefinition({ namespace, threshold: 2, owners }), serial: 1, store: ctx.store });
      const result = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], request, defined, SETTLE_MS);
      const met = result.met || (await waitFor(defined, (value) => value, EFFECT_MS)).met;
      const listed = await ctx.wire.decentralizedNamespaces(UNITS.a, ctx.store, namespace);
      return {
        answer: met
          ? `Defined after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}). Listed on bank-a by the computed id, threshold ${listed[0]?.threshold}, owners ${listed[0]?.owners.length}.`
          : `Not defined after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}).`,
        evidence: { signedOn: result.signedOn, outcomes: result.outcomes, ms: result.ms, listed },
      };
    },
  );
});

test("party: hosting a party in the namespace", async () => {
  await answer(
    "party",
    "Whose signatures does hosting a party in the namespace take, with bank-a Submission, bank-b and the SV Confirmation, threshold 1?",
    async () => {
      const request = authorizeProposal({ mapping: partyToParticipant({ party, ...hosts(1, "submission") }), serial: 1, store: ctx.store });
      const result = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], request, effective(1, "submission"), SETTLE_MS);
      const met = result.met || (await waitFor(effective(1, "submission"), (value) => value, EFFECT_MS)).met;
      const mapping = await mappingOn(ctx, UNITS.a, party);
      return {
        answer: met
          ? `Hosted after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}): ${hostingLine(mapping!, ctx.unitOf)}.`
          : `Not hosted after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}).`,
        evidence: { signedOn: result.signedOn, outcomes: result.outcomes, ms: result.ms },
      };
    },
  );
});

test("issue: the party issues a Token at threshold 1", async () => {
  await answer("issue", "At threshold 1, can the party issue a hello Token to alice from bank-a, its Submission host?", async () => {
    const upload = await uploadHelloDar(ctx, UNITS.sv);
    const user = await userOn(ctx, UNITS.a, actor, [`actAs:${party}`]);
    if (user.refused !== null) throw new Error(`making ${actor}: ${user.refused}`);
    const outcome = await submit(
      user.target,
      actor,
      [party],
      [createCommand(A0_TEMPLATES.token, { issuer: party, owner: parties.alice, description: "E22 token" })],
      `e22-${run}-issue`,
    );
    if (outcome.ok) token = outcome.created.find((item) => item.templateId.endsWith(":Hello:Token"))?.contractId ?? null;
    return {
      answer: `DAR on the SV's participant: ${upload.detail}. The Token: ${outcomeLine(outcome)}.`,
      evidence: { upload, issued: outcome.ok, code: outcome.ok ? null : outcome.code },
    };
  });
});

test("raise: every host to Confirmation, threshold 2", async () => {
  await answer("raise", "Whose signatures does moving every host to Confirmation and the threshold to 2 take?", async () => {
    const request = authorizeProposal({
      mapping: partyToParticipant({ party, ...hosts(2, "confirmation") }),
      serial: ((await mappingOn(ctx, UNITS.a, party))?.serial ?? 1) + 1,
      store: ctx.store,
    });
    const result = await proposeUntil(ctx, [UNITS.a, UNITS.b, UNITS.sv], request, effective(2, "confirmation"), SETTLE_MS);
    const met = result.met || (await waitFor(effective(2, "confirmation"), (value) => value, EFFECT_MS)).met;
    const mapping = await mappingOn(ctx, UNITS.a, party);
    return {
      answer: met
        ? `In effect after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}): ${hostingLine(mapping!, ctx.unitOf)}.`
        : `Not in effect after proposals on ${result.signedOn.join(", ")} (${authorizeLine(result.outcomes)}). Now: ${mapping === null ? "no mapping" : hostingLine(mapping, ctx.unitOf)}.`,
      evidence: { signedOn: result.signedOn, outcomes: result.outcomes, ms: result.ms },
    };
  });
});

test("confirm: transactions that need two of three hosts", async () => {
  await answer("confirm", "With threshold 2, do alice's offer and bob's accept, which each need the party's confirmation, commit?", async () => {
    if (token === null) throw new Error("no Token was issued, so there is nothing to offer");
    const jsonApi = (unit: string) => ctx.net.endpoint(unit, "json-api").address;
    const alice = directTarget(jsonApi(UNITS.a), await ctx.net.token(A0_USERS.alice, UNITS.a));
    const bob = directTarget(jsonApi(UNITS.b), await ctx.net.token(A0_USERS.bob, UNITS.b));
    const offer = await submit(
      alice,
      A0_USERS.alice,
      [parties.alice],
      [exerciseCommand(A0_TEMPLATES.token, token, "Offer", { newOwner: parties.bob })],
      `e22-${run}-offer`,
    );
    const offerCid = offer.ok ? offer.created.find((item) => item.templateId.endsWith(":Hello:TransferOffer"))?.contractId : undefined;
    const accept =
      offerCid === undefined
        ? null
        : await submit(bob, A0_USERS.bob, [parties.bob], [exerciseCommand(A0_TEMPLATES.offer, offerCid, "Accept", {})], `e22-${run}-accept`);
    const seen = accept?.ok === true ? await seenBy(ctx, accept.updateId) : null;
    return {
      answer: `alice's offer: ${outcomeLine(offer)}. bob's accept: ${accept === null ? "not tried" : outcomeLine(accept)}.${
        seen === null
          ? ""
          : ` The accept, read on each participant: ${Object.entries(seen)
              .map(([unit, what]) => `${unit} ${what}`)
              .join(", ")}.`
      }`,
      evidence: { offer: offer.ok ? offer.ms : { code: offer.code }, accept: accept === null ? null : accept.ok ? accept.ms : { code: accept.code }, seen },
    };
  });
});

test("submit: acting as the party at threshold 2", async () => {
  await answer("submit", "With every host at Confirmation and threshold 2, can a user with actAs the party still submit as it?", async () => {
    const user = directTarget(ctx.net.endpoint(UNITS.a, "json-api").address, await ctx.net.token(actor, UNITS.a));
    const outcome = await submit(
      user,
      actor,
      [party],
      [createCommand(A0_TEMPLATES.token, { issuer: party, owner: parties.alice, description: "E22 at threshold 2" })],
      `e22-${run}-t2`,
    );
    return {
      answer: `From bank-a: ${outcomeLine(outcome)}.`,
      evidence: outcome.ok ? { submitted: "committed" } : { code: outcome.code, status: outcome.status },
    };
  });
});
