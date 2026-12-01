// What the SV looks like right now. A node that cannot be reached is reported as unknown, never as
// absent.

import { NodeError, type Observation, type ProbeContext, type SvUnitSpec } from "@sandtable/model";
import { blockBase, endpointsOf, svBindings } from "./ports.ts";
import { ADMIN_USER } from "./steps.ts";

type Answer = { ok: true; ready: boolean; what: string } | { ok: false; reason: string };

async function ask(what: string, check: () => Promise<boolean>): Promise<Answer> {
  try {
    return { ok: true, ready: await check(), what };
  } catch (error) {
    const reason =
      error instanceof NodeError ? `${what} ${error.reason}: ${error.message}` : `${what}: ${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, reason };
  }
}

export async function probeSv(unit: SvUnitSpec, ctx: ProbeContext): Promise<Observation> {
  const state = ctx.state.units[unit.id];
  if (state === undefined) return { status: "absent", detail: "not created yet", participantId: null, operatorParty: null, endpoints: [] };
  const known = {
    participantId: state.identity?.participantId ?? null,
    operatorParty: state.identity?.operatorParty ?? null,
    endpoints: endpointsOf(svBindings(blockBase(ctx.spec, state.block))),
  };
  if (state.intent === "stopped") return { status: "stopped", detail: null, ...known };
  if (ctx.signal.aborted) return { status: "unknown", detail: "the probe was cancelled", ...known };

  const answers = await Promise.all([
    ask("the participant", () => ctx.nodes.ledger(unit.id, { userId: ADMIN_USER }).ready()),
    ask("the SV app", () => ctx.nodes.svApp().ready()),
    ask("Scan", () => ctx.nodes.scan().ready()),
    ask("the validator app", () => ctx.nodes.validatorApp(unit.id).ready()),
  ]);
  if (answers.every((answer) => !answer.ok))
    return { status: "unknown", detail: answers.map((answer) => (answer.ok ? "" : answer.reason)).join("; "), ...known };
  const failing = answers.flatMap((answer) => (answer.ok ? (answer.ready ? [] : [`${answer.what} is not ready`]) : [answer.reason]));
  if (failing.length === 0) return { status: "running", detail: null, ...known };
  return { status: "degraded", detail: failing.join("; "), ...known };
}
