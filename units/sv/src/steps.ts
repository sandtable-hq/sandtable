// The steps that make the SV join its network. The SV founds the network, so joining has nothing to
// prepare: it settles once the layout has started the shared processes and the SV's apps answer.

import { setTimeout as sleep } from "node:timers/promises";
import { NodeError, type LedgerRight, type StepContext, type StepDef, type UnitSteps } from "@sandtable/model";

// Upstream LocalNet's admin user on every participant, and the user Sandtable reads whole
// participants with (PLAN.md sections 6.6 and 8.2).
export const ADMIN_USER = "ledger-api-user";
export const READER_USER = "st-reader";

const POLL_MS = 5000;
const READ_ANY_PARTY: LedgerRight = { kind: "readAsAnyParty" };

// The SV is ready when the SV app, Scan, and the SV's own validator app answer. The validator app is
// the last of them, about a minute after Scan (spike, F8).
async function svReady(ctx: StepContext, id: string): Promise<{ ready: boolean; waitingFor: string[] }> {
  const checks: [string, () => Promise<boolean>][] = [
    ["the SV app", () => ctx.nodes.svApp().ready()],
    ["Scan", () => ctx.nodes.scan().ready()],
    ["the SV's validator app", () => ctx.nodes.validatorApp(id).ready()],
  ];
  const answers = await Promise.all(
    checks.map(async ([name, check]) => {
      try {
        return (await check()) ? null : name;
      } catch (error) {
        if (error instanceof NodeError) return `${name} (${error.reason})`;
        throw error;
      }
    }),
  );
  const waitingFor = answers.filter((answer): answer is string => answer !== null);
  return { ready: waitingFor.length === 0, waitingFor };
}

export function waitReadyStep(id: string, pollMs = POLL_MS): StepDef {
  return {
    id: `${id}:wait-ready`,
    class: "safe",
    title: `Wait until the SV app and Scan of ${id} are ready`,
    interrupts: null,
    loses: null,
    // A cold start of the SV took 135 seconds in the shared processes (spike, F14). Upstream's own
    // start script waits up to 700.
    deadlineMs: 900_000,
    async probe(ctx) {
      try {
        return (await svReady(ctx, id)).ready ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      for (;;) {
        const answer = await svReady(ctx, id);
        if (answer.ready) return;
        ctx.progress?.(`waiting for ${answer.waitingFor.join(", ")}`);
        try {
          await sleep(pollMs, undefined, { signal: ctx.signal });
        } catch {
          throw new Error(`${id}: gave up waiting for ${answer.waitingFor.join(", ")}`);
        }
      }
    },
  };
}

export function recordIdentityStep(id: string): StepDef {
  return {
    id: `${id}:record-identity`,
    class: "safe",
    title: `Record the participant id and operator party of ${id}`,
    interrupts: null,
    loses: null,
    deadlineMs: 60_000,
    async probe(ctx) {
      const identity = ctx.state.units[id]?.identity;
      return identity !== undefined && identity.operatorParty !== undefined ? "done" : "not-done";
    },
    async act(ctx) {
      const unit = ctx.state.units[id];
      if (unit === undefined) throw new Error(`state has no entry for ${id}. The operation engine creates it before the unit's steps run`);
      const participantId = await ctx.nodes.ledger(id, { userId: ADMIN_USER }).participantId();
      const operatorParty = await ctx.nodes.validatorApp(id).operatorParty();
      unit.identity = { participantId, operatorParty };
      ctx.log(`${id} is participant ${participantId}, operating as ${operatorParty}`);
    },
  };
}

// The user collectors read the whole SV participant with, as on every validator.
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

export function joinSteps(id: string): UnitSteps {
  return { prepare: [], settle: [waitReadyStep(id), recordIdentityStep(id), readerUserStep(id)] };
}
