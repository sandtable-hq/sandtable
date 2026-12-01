// "Can this user do it?" The answer comes from the user's rights as the node reports them, read as
// Sandtable's admin user, with what each right includes (shared/rights.ts). On request it is
// proved with the user's own token: a read that changes nothing, whose refusal is the node's own
// answer. A refusal is reported as denied with the node's error code, never as an empty answer.
//
// Nothing here submits a command. Acting and executing are checked by the node only when a command
// is submitted or a prepared transaction executed, which are not harmless, so the proof reads instead
// and says what the read shows and what it does not.

import { NodeError, type LedgerApi, type LedgerRight, type ServerContext } from "@sandtable/model";
import { flagOf, type CheckRequest } from "../shared/requests.ts";
import { describeAbility, describeRight, grantsOf, parseRight, type PartyName } from "../shared/rights.ts";
import type { CheckResponse, NodeFailure, PartyRef, Proof, ProofStep, Verdict } from "../shared/types.ts";
import { adminLedger, requireValidator } from "./context.ts";
import { asAdmin, failureOf, invalid, isUserNotFound } from "./errors.ts";
import { localPartiesOf, partyNamer, partyRef, resolveNames } from "./parties.ts";

export async function check(body: CheckRequest, ctx: ServerContext): Promise<CheckResponse> {
  const [spec, state] = await Promise.all([ctx.network.spec(), ctx.network.state()]);
  requireValidator(spec, body.on);
  const parsed = parseRight(body.ability, body.party);
  if (!parsed.ok) throw invalid(parsed.error);
  const admin = adminLedger(ctx, body.on);

  let ability: LedgerRight;
  let party: PartyRef | null = null;
  if ("party" in parsed.right) {
    const name = parsed.right.party;
    const ids = await resolveNames([name], body.on, state, () => asAdmin(`reading the parties of ${body.on}`, () => localPartiesOf(admin)));
    const id = ids.get(name) ?? name;
    ability = { kind: parsed.right.kind, party: id };
    party = partyRef(state, body.on, id);
  } else {
    ability = parsed.right;
  }

  const name = partyNamer(state);
  const question = `Can ${body.user} ${describeAbility(ability, name)} on ${body.on}?`;
  let rights: LedgerRight[] | null = null;
  let userExists: boolean | null = null;
  let failure: NodeFailure | null = null;
  try {
    rights = await admin.rights(body.user);
    userExists = true;
  } catch (error) {
    if (isUserNotFound(error)) {
      rights = [];
      userExists = false;
    } else {
      failure = failureOf(error);
    }
  }

  const grantedBy = rights === null ? [] : grantsOf(rights, ability);
  let verdict: Verdict;
  let reason: string;
  if (rights === null) {
    verdict = "unknown";
    reason = `The rights of ${body.user} on ${body.on} could not be read: ${failure?.message ?? "no answer"}`;
  } else if (userExists === false) {
    verdict = "denied";
    reason = `${body.on} has no user "${body.user}" (USER_NOT_FOUND). The node refuses every request signed for it.`;
  } else if (grantedBy.length > 0) {
    verdict = "allowed";
    reason = `Allowed by ${grantedBy.map((grant) => `"${describeRight(grant.right, name)}"`).join(", ")}.`;
    if (grantedBy.every((grant) => grant.basis === "assumed"))
      reason += " The Ledger API documents do not say that this right includes it. Prove it to let the node answer.";
  } else {
    verdict = "denied";
    reason = `${body.user} holds no right that allows it${rights.length === 0 ? ": it has no rights at all" : ""}, so the node refuses it.`;
  }

  const proof = flagOf(body.prove, false) ? await prove(ctx, body.on, body.user, ability, rights, userExists, name) : null;
  return { unit: body.on, user: body.user, ability, party, question, verdict, reason, rights, grantedBy, userExists, failure, proof };
}

// Runs one read as the user. A refusal of the user is "denied", with the node's code. The node saying
// the user does not exist is a refusal too. Anything else, such as no answer, is "unknown".
async function attempt(what: string, expected: ProofStep["expected"], run: () => Promise<unknown>): Promise<ProofStep> {
  try {
    await run();
    return { what, expected, outcome: "allowed", failure: null };
  } catch (error) {
    const refused = (error instanceof NodeError && error.reason === "unauthorized") || isUserNotFound(error);
    return { what, expected, outcome: refused ? "denied" : "unknown", failure: failureOf(error) };
  }
}

function expectation(allowed: boolean | null): ProofStep["expected"] {
  return allowed === null ? null : allowed ? "allowed" : "denied";
}

// What the proof reads for an ability, and what a pass shows.
interface ProofPlan {
  covers: string;
  // The second read, after signing in. Absent when no harmless read shows anything about the ability.
  read?: { what: string; expected: (rights: readonly LedgerRight[]) => boolean; run: (ledger: LedgerApi, end: number) => Promise<unknown> };
}

function proofPlan(user: string, ability: LedgerRight, name: PartyName): ProofPlan {
  switch (ability.kind) {
    case "actAs":
    case "readAs": {
      const party = ability.party;
      const read = {
        what: `a page of updates as ${name(party)}, from the ledger end`,
        expected: (rights: readonly LedgerRight[]) => grantsOf(rights, { kind: "readAs", party }).length > 0,
        run: (ledger: LedgerApi, end: number) => ledger.updatesPage({ afterOffset: end, maxPageSize: 1, filter: { kind: "parties", parties: [party] } }),
      };
      return ability.kind === "readAs"
        ? { covers: `A read as ${name(party)} with ${user}'s own token. A pass shows the node lets ${user} read as ${name(party)}.`, read }
        : {
            covers: `A read as ${name(party)} with ${user}'s own token. A pass shows the node lets ${user} read as ${name(party)}, which act-as includes. Acting itself is checked by the node only when a command is submitted, which is not harmless, so it is not tried.`,
            read,
          };
    }
    case "actAsAnyParty":
    case "readAsAnyParty": {
      const read = {
        what: "a page of updates for every party, from the ledger end",
        expected: (rights: readonly LedgerRight[]) => grantsOf(rights, { kind: "readAsAnyParty" }).length > 0,
        run: (ledger: LedgerApi, end: number) => ledger.updatesPage({ afterOffset: end, maxPageSize: 1, filter: { kind: "any-party" } }),
      };
      return ability.kind === "readAsAnyParty"
        ? { covers: `A participant-wide read with ${user}'s own token. A pass shows the node lets ${user} read as any party.`, read }
        : {
            covers: `A participant-wide read with ${user}'s own token. A pass shows the node lets ${user} read as any party, which Sandtable assumes act-as-any-party includes. Acting itself is not tried: a submission is not harmless.`,
            read,
          };
    }
    case "participantAdmin":
    case "identityProviderAdmin":
      return {
        covers: `Listing the users with ${user}'s own token. Listing users needs participant admin or identity provider admin, so a pass shows ${user} has one of them.`,
        read: {
          what: "the list of users",
          expected: (rights) => rights.some((right) => right.kind === "participantAdmin" || right.kind === "identityProviderAdmin"),
          run: (ledger) => ledger.users(),
        },
      };
    case "executeAs":
    case "executeAsAnyParty":
      return {
        covers: `Only signing in with ${user}'s own token is tried. Execute-as does not include reading, so no read shows it, and executing a prepared transaction is not harmless.`,
      };
  }
}

async function prove(
  ctx: ServerContext,
  unit: string,
  user: string,
  ability: LedgerRight,
  rights: LedgerRight[] | null,
  userExists: boolean | null,
  name: PartyName,
): Promise<Proof> {
  const ledger = ctx.nodes.ledger(unit, { userId: user });
  const plan = proofPlan(user, ability, name);
  const steps: ProofStep[] = [];
  // Reading the ledger end needs only a user the node knows ("public" in the Ledger API's table).
  let end = 0;
  const signIn = await attempt("the ledger end", expectation(userExists), async () => {
    end = (await ledger.ledgerEnd([])).offset;
  });
  steps.push(signIn);
  if (signIn.outcome === "allowed" && plan.read !== undefined) {
    const read = plan.read;
    steps.push(await attempt(read.what, expectation(rights === null ? null : read.expected(rights)), () => read.run(ledger, end)));
  }
  const outcome: Verdict = steps.some((step) => step.outcome === "denied")
    ? "denied"
    : steps.some((step) => step.outcome === "unknown")
      ? "unknown"
      : "allowed";
  const agrees = steps.some((step) => step.outcome === "unknown" || step.expected === null) ? null : steps.every((step) => step.outcome === step.expected);
  return { covers: plan.covers, steps, outcome, agrees };
}
