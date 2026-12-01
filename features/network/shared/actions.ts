// What each network action does, interrupts, loses, and keeps in the shared layout (PLAN.md section
// 6.7). The screen states these before it asks the daemon for a plan, and the CLI summaries say the
// same. The plan the daemon returns then names every step, and approving it is a separate decision.
//
// Taking a validator offline and bringing it online restart nothing: every step of their plans is
// safe, so the plan runs as soon as it is made. What they interrupt is said before they are asked
// for, here.

import { PORT_BLOCK_SIZE, type StepClass } from "@sandtable/model";

export const NETWORK_ACTIONS = ["add", "park", "resume", "offline", "online", "remove"] as const;
export type NetworkAction = (typeof NETWORK_ACTIONS)[number];

export interface ActionEffect {
  // The most severe class of the plan's steps.
  stepClass: StepClass;
  // Whether the plan restarts the shared processes, which every node in them feels.
  restarts: boolean;
  // What happens when the plan runs.
  does: string;
  interrupts: string;
  // What is deleted. Null when nothing is.
  loses: string | null;
  // What stays, when that is worth saying.
  keeps: string | null;
}

// The restart every change to the set of running nodes costs (PLAN.md sections 6.2 and 6.7).
export const RESTART_INTERRUPTS =
  "The shared processes restart once for the whole plan, however many changes it holds. Every node in them is away for one to two minutes.";
export const SHARED_RESTART = `${RESTART_INTERRUPTS} Data is kept.`;

// What a validator taken offline stops doing, until it is brought online.
export function offlineInterrupts(id: string): string {
  return (
    `${id} stops seeing and confirming transactions, and its apps get errors, until it is brought online. ` +
    `Transactions that need one of its parties to confirm them do not complete meanwhile. No other node is interrupted.`
  );
}

export function portBlock(portBase: number | null): string {
  return portBase === null ? "its port block" : `its port block ${portBase}–${portBase + PORT_BLOCK_SIZE - 1}`;
}

export function actionEffect(action: NetworkAction, unit: { id: string; portBase?: number | null } | null = null): ActionEffect {
  const id = unit?.id ?? "the validator";
  switch (action) {
    case "add":
      return {
        stepClass: "disruptive",
        restarts: true,
        does: "Issues an onboarding secret from the SV for each new validator, creates its databases, and restarts the shared processes with the new configuration.",
        interrupts: SHARED_RESTART,
        loses: null,
        keeps: null,
      };
    case "park":
      return {
        stepClass: "disruptive",
        restarts: true,
        does: `Leaves ${id} out of the running configuration and restarts the shared processes without it.`,
        interrupts: `${SHARED_RESTART} About 170 seconds with ten validators.`,
        loses: null,
        keeps: `Its databases, onboarding secret, and port block are kept, so it comes back with the same identity.`,
      };
    case "resume":
      return {
        stepClass: "disruptive",
        restarts: true,
        does: `Includes ${id} in the running configuration again, with the same identity, and restarts the shared processes with it.`,
        interrupts: `${SHARED_RESTART} About 190 seconds with ten validators.`,
        loses: null,
        keeps: null,
      };
    case "offline":
      return {
        stepClass: "safe",
        restarts: false,
        does: `Disconnects ${id}'s participant from its synchronizers through the Admin API. Its processes keep running, and nothing restarts.`,
        interrupts: offlineInterrupts(id),
        loses: null,
        keeps:
          `Nothing is lost: its databases, identity, and parties stay, and it is kept offline after the shared processes restart. ` +
          `Whether its validator app connects it again by itself is not known yet (PLAN.md section 6.7); if it does, its status says so.`,
      };
    case "online":
      return {
        stepClass: "safe",
        restarts: false,
        does: `Connects ${id}'s participant to its synchronizers again through the Admin API. Nothing restarts.`,
        interrupts: `Nothing. ${id} catches up on what it missed while it was offline, which takes longer the longer it was away.`,
        loses: null,
        keeps: null,
      };
    case "remove":
      return {
        stepClass: "destructive",
        restarts: true,
        does: `Restarts the shared processes without ${id}, then drops its databases and forgets its onboarding secret and port block.`,
        interrupts: `${RESTART_INTERRUPTS} The other nodes keep their data.`,
        loses: `the two databases of ${id}, the participant's and the validator app's, with all its ledger data and keys; its onboarding secret; and ${portBlock(unit?.portBase ?? null)}`,
        keeps:
          `Its license, topology transactions, and party hostings remain on the synchronizer, and it is shown as departed. ` +
          `Adding ${id === "the validator" ? "the same id" : id} again creates a new identity, and the SV then lists two licenses for that name.`,
      };
  }
}

// The lines a person reads before asking for the plan: what it does, interrupts, loses, and keeps.
export function actionLines(action: NetworkAction, unit: { id: string; portBase?: number | null } | null = null): string[] {
  const effect = actionEffect(action, unit);
  const lines = [effect.does, effect.interrupts];
  if (effect.loses) lines.push(`Loses ${effect.loses}.`);
  if (effect.keeps) lines.push(effect.keeps);
  return lines;
}
