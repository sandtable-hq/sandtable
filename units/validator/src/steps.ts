// The steps that make a validator join or leave a network (PLAN.md sections 7.4 and 7.5). Each step
// probes first, so a step that already took effect is skipped when an operation resumes after a crash.
//
// A change runs every unit's `prepare` steps, then the layout's steps, then every unit's `settle`
// steps. Joining prepares by issuing the onboarding secret, which the validator's configuration
// needs, and settles once the layout has restarted the shared processes with it.

import { setTimeout as sleep } from "node:timers/promises";
import { NodeError, partyHint, type LedgerRight, type StepContext, type StepDef, type UnitState, type UnitSteps } from "@sandtable/model";
import { ADMIN_USER, READER_USER } from "./config.ts";

// How often waiting steps ask again.
const POLL_MS = 5000;

const READ_ANY_PARTY: LedgerRight = { kind: "readAsAnyParty" };

function unitState(ctx: StepContext, id: string): UnitState {
  const unit = ctx.state.units[id];
  if (unit === undefined) throw new Error(`state has no entry for ${id}. The operation engine creates it before the unit's steps run`);
  return unit;
}

// Asks until `ready` answers true or the step's signal is aborted. A NodeError means the node is not
// up yet and is asked again. Any other error stops the wait.
export async function waitUntil(ready: () => Promise<boolean>, signal: AbortSignal, what: string, pollMs = POLL_MS): Promise<void> {
  for (;;) {
    let last = "not ready yet";
    try {
      if (await ready()) return;
    } catch (error) {
      if (!(error instanceof NodeError)) throw error;
      last = `${error.reason}: ${error.message}`;
    }
    if (signal.aborted) throw new Error(`${what}: gave up waiting (${last})`);
    try {
      await sleep(pollMs, undefined, { signal });
    } catch {
      throw new Error(`${what}: gave up waiting (${last})`);
    }
  }
}

async function readyOrFalse(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof NodeError) return false;
    throw error;
  }
}

// Prepare: the SV issues a secret for this validator. A secret is kept as issued and reused, never
// replaced or blanked, because a changed value in the rendered configuration would make the shared
// process restart, and the SV may already have used it to grant a license (spike, F15 case c7). A
// secret issued just before a crash and never saved is simply never used.
export function issueSecretStep(id: string): StepDef {
  return {
    id: `${id}:issue-onboarding-secret`,
    class: "safe",
    title: `Get an onboarding secret for ${id} from the SV`,
    interrupts: null,
    loses: null,
    deadlineMs: 60_000,
    async probe(ctx) {
      return ctx.state.units[id]?.onboardingSecret !== undefined ? "done" : "not-done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      if (unit.onboardingSecret !== undefined) return;
      const value = await ctx.nodes.svApp().issueOnboardingSecret();
      if (value.length === 0) throw new Error(`the SV returned an empty onboarding secret for ${id}`);
      unit.onboardingSecret = { value, issuedAt: new Date().toISOString() };
      ctx.log(`issued an onboarding secret for ${id}`);
    },
  };
}

// Settle: the layout has already waited for the shared processes. This waits for this validator's
// app, which is ready once it has onboarded and connected to its synchronizer.
export function waitReadyStep(id: string, pollMs = POLL_MS): StepDef {
  return {
    id: `${id}:wait-ready`,
    class: "safe",
    title: `Wait until ${id}'s validator app is ready`,
    interrupts: null,
    loses: null,
    deadlineMs: 600_000,
    async probe(ctx) {
      try {
        return (await readyOrFalse(() => ctx.nodes.validatorApp(id).ready())) ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      // Ready once it has onboarded and connected to its synchronizer.
      ctx.progress?.(`waiting for ${id}'s validator app to onboard and connect`);
      await waitUntil(() => ctx.nodes.validatorApp(id).ready(), ctx.signal, `${id}'s validator app`, pollMs);
    },
  };
}

// Settle: records the participant id and the operator party. Both are checked against what the
// configuration asked for, so a mix-up of ports between nodes shows up here and not later.
export function recordIdentityStep(id: string): StepDef {
  return {
    id: `${id}:record-identity`,
    class: "safe",
    title: `Record ${id}'s participant id and operator party`,
    interrupts: null,
    loses: null,
    deadlineMs: 60_000,
    async probe(ctx) {
      const identity = ctx.state.units[id]?.identity;
      return identity !== undefined && identity.operatorParty !== undefined ? "done" : "not-done";
    },
    async act(ctx) {
      const unit = unitState(ctx, id);
      const participantId = await ctx.nodes.ledger(id, { userId: ADMIN_USER }).participantId();
      if (!participantId.startsWith(`${id}::`)) throw new Error(`${id}'s Ledger API answered with participant ${participantId}, which is not ${id}'s`);
      const operatorParty = await ctx.nodes.validatorApp(id).operatorParty();
      const hint = partyHint(id);
      if (!operatorParty.startsWith(`${hint}::`)) throw new Error(`${id}'s validator app operates as ${operatorParty}, expected a party with the hint ${hint}`);
      unit.identity = { participantId, operatorParty };
      ctx.log(`${id} is participant ${participantId}, operating as ${operatorParty}`);
    },
  };
}

// Settle: the user collectors read a whole participant with, with the right to read as any party
// (PLAN.md section 8.2). The join's own admin user creates it.
export function readerUserStep(id: string): StepDef {
  return {
    id: `${id}:create-reader-user`,
    class: "safe",
    title: `Create Sandtable's reader user on ${id}`,
    interrupts: null,
    loses: null,
    deadlineMs: 60_000,
    async probe(ctx) {
      try {
        const rights = await ctx.nodes.ledger(id, { userId: ADMIN_USER }).rights(READER_USER);
        return rights.some((right) => right.kind === READ_ANY_PARTY.kind) ? "done" : "not-done";
      } catch (error) {
        if (error instanceof NodeError && error.reason === "not-found") return "not-done";
        return "unknown";
      }
    },
    async act(ctx) {
      const ledger = ctx.nodes.ledger(id, { userId: ADMIN_USER });
      const { created } = await ledger.createUser({ id: READER_USER, rights: [READ_ANY_PARTY] });
      if (created) return;
      const rights = await ledger.rights(READER_USER);
      if (!rights.some((right) => right.kind === READ_ANY_PARTY.kind)) await ledger.grantRights(READER_USER, [READ_ANY_PARTY]);
    },
  };
}

// Settle of a removal: the layout has restarted the shared processes without the validator. Its
// instance is forgotten, with its onboarding secret and port block, and it is kept as departed,
// because its license, topology transactions, and party hostings remain on the synchronizer (spike,
// F16). Adding the same id again creates a new instance with a new identity.
export function departStep(id: string): StepDef {
  return {
    id: `${id}:depart`,
    class: "destructive",
    title: `Forget ${id}'s instance and keep it as departed`,
    interrupts: null,
    loses: `${id}'s onboarding secret and port block. Adding ${id} again creates a new participant, and the SV then lists two licenses for its party hint`,
    deadlineMs: 10_000,
    async probe(ctx) {
      return ctx.state.units[id] === undefined ? "done" : "not-done";
    },
    async act(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) return;
      if (!ctx.state.departed.some((entry) => entry.instanceId === unit.instanceId)) {
        ctx.state.departed.push({
          id,
          instanceId: unit.instanceId,
          kind: unit.kind,
          ...(unit.identity !== undefined ? { participantId: unit.identity.participantId } : {}),
          removedAt: new Date().toISOString(),
        });
      }
      delete ctx.state.units[id];
      ctx.log(`${id} departed${unit.identity !== undefined ? `, participant ${unit.identity.participantId}` : ""}`);
    },
  };
}

export function joinSteps(id: string): UnitSteps {
  return { prepare: [issueSecretStep(id)], settle: [waitReadyStep(id), recordIdentityStep(id), readerUserStep(id)] };
}

export function leaveSteps(id: string): UnitSteps {
  return { prepare: [], settle: [departStep(id)] };
}
