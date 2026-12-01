// What a validator looks like right now, from state and from its own APIs. A node that cannot be
// reached is reported as unknown, never as absent (PLAN.md section 8, rule 10 of section 19).
//
// A validator whose intent is offline is judged by what its participant's Admin API lists as
// connected, never by guess (model status.ts): stopped when it is connected to no synchronizer,
// running or degraded when it is connected again, and unknown when the list cannot be read.

import { NodeError, type Observation, type ProbeContext, type ValidatorUnitSpec } from "@sandtable/model";
import { ADMIN_USER } from "./config.ts";
import { connectedOnes, participantAdmin } from "./connectivity.ts";
import { blockBase, endpointsOf, validatorBindings, validatorPorts } from "./ports.ts";

type Answer = { ok: true; ready: boolean } | { ok: false; reason: string };

function reasonOf(what: string, error: unknown): string {
  return error instanceof NodeError ? `${what} ${error.reason}: ${error.message}` : `${what}: ${error instanceof Error ? error.message : String(error)}`;
}

async function ask(what: string, check: () => Promise<boolean>): Promise<Answer> {
  try {
    return { ok: true, ready: await check() };
  } catch (error) {
    return { ok: false, reason: reasonOf(what, error) };
  }
}

export async function probeValidator(unit: ValidatorUnitSpec, ctx: ProbeContext): Promise<Observation> {
  const state = ctx.state.units[unit.id];
  if (state === undefined) return { status: "absent", detail: "not created yet", participantId: null, operatorParty: null, endpoints: [] };

  const known = {
    participantId: state.identity?.participantId ?? null,
    operatorParty: state.identity?.operatorParty ?? null,
    endpoints: endpointsOf(validatorBindings(validatorPorts(blockBase(ctx.spec, state.block)))),
  };
  if (state.condemned !== undefined) return { status: "removing", detail: "an approved removal is in progress", ...known };
  if (state.intent === "stopped") return { status: "stopped", detail: "parked: left out of the running configuration, its databases kept", ...known };
  if (state.onboardingSecret === undefined) return { status: "absent", detail: "not joined yet: no onboarding secret has been issued", ...known };
  if (ctx.signal.aborted) return { status: "unknown", detail: "the probe was cancelled", ...known };

  // Offline: what the participant's Admin API lists decides.
  let reconnected: string | null = null;
  if (state.intent === "offline") {
    let connected;
    try {
      connected = connectedOnes(await participantAdmin(ctx.nodes, unit.id).synchronizers());
    } catch (error) {
      return { status: "unknown", detail: `its intent is offline, but whether it is disconnected cannot be read: ${reasonOf("Admin API", error)}`, ...known };
    }
    if (connected.length === 0) {
      return {
        status: "stopped",
        detail: "offline: its participant is disconnected from its synchronizers. Its processes run, and its data is kept",
        ...known,
      };
    }
    reconnected =
      `it should be offline, but its participant is connected to ${connected.map((connection) => connection.alias).join(", ")} again. ` +
      "Something other than Sandtable connected it, perhaps its validator app. Take it offline again";
  }

  const [participant, app] = await Promise.all([
    ask("participant", () => ctx.nodes.ledger(unit.id, { userId: ADMIN_USER }).ready()),
    ask("validator app", () => ctx.nodes.validatorApp(unit.id).ready()),
  ]);
  if (!participant.ok && !app.ok)
    return { status: "unknown", detail: [reconnected, participant.reason, app.reason].filter((part) => part !== null).join("; "), ...known };
  const failing = [
    ...(participant.ok ? (participant.ready ? [] : ["the participant is not ready"]) : [participant.reason]),
    ...(app.ok ? (app.ready ? [] : ["the validator app is not ready"]) : [app.reason]),
  ];
  const detail = [reconnected, ...failing].filter((part) => part !== null).join("; ");
  if (failing.length === 0) return { status: "running", detail: detail === "" ? null : detail, ...known };
  return { status: "degraded", detail, ...known };
}
