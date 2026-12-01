// What a change costs in the shared layout (PLAN.md sections 6.7 and 7.4). Every change to the set of
// nodes restarts the shared Canton and Splice processes, and one plan applies all of its changes with
// a single restart. Postgres is never restarted for one: its definition does not depend on the units.

import type { ChangeCost, RenderedLayout, UnitKindName } from "@sandtable/model";
import { recordOf } from "./record.ts";
import { HOSTS } from "./upstream.ts";

// Seconds until every node is ready, from the spike's measurements (PLAN.md section 3, spike F14 to
// F16): a cold start of the SV in 135 s; a restart with three validators in 100 s and with ten in 95 to
// 190 s depending on the change. Slightly above what was measured.
export const COLD_START_SECONDS = 135;
export const RESTART_SECONDS = 90;
export const PER_VALIDATOR_SECONDS = 10;

export function classifyShared(before: RenderedLayout | null, after: RenderedLayout): ChangeCost {
  const next = recordOf(after);
  const validators = next?.units.filter((unit) => unit.kind === "validator").length ?? 0;
  // A first start starts everything and interrupts nothing.
  if (before === null) return { restarts: [], expectedSeconds: COLD_START_SECONDS + PER_VALIDATOR_SECONDS * validators, class: "safe" };
  const previous = recordOf(before);
  // Without both records, nothing can be said about which host stays: assume each restarts.
  const restarts = HOSTS.filter((host) => previous === null || next === null || previous.services[host]?.fingerprint !== next.services[host]?.fingerprint);
  if (restarts.length === 0) return { restarts: [], expectedSeconds: 0, class: "safe" };
  return { restarts: [...restarts], expectedSeconds: RESTART_SECONDS + PER_VALIDATOR_SECONDS * validators, class: "disruptive" };
}

// The hosts a unit kind runs in, for status and logs.
export function hostsOfShared(kind: UnitKindName): string[] {
  switch (kind) {
    case "sv":
    case "validator":
      return ["postgres", "canton", "splice"];
    case "synchronizer":
      return ["postgres", "canton"];
  }
}
