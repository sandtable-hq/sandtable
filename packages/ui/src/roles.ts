// The colors of a workflow's roles. Each role takes the next of six role colors in the order the
// workflow lists its roles, so the same role keeps its color wherever it is drawn. A seventh role
// and beyond are drawn in the neutral tone: the colors never repeat, because two roles in one color
// would read as one. A role's name is always written next to its color. Pure, so it is tested
// without a browser.

import type { CSSProperties } from "react";

export const ROLE_COLORS = 6;

export type RoleSlot = 1 | 2 | 3 | 4 | 5 | 6;

/** Each role's color slot, in the order given; null past the sixth. */
export function roleSlots(ids: readonly string[]): Map<string, RoleSlot | null> {
  const slots = new Map<string, RoleSlot | null>();
  for (const id of ids) {
    if (slots.has(id)) continue;
    const next = slots.size + 1;
    slots.set(id, next <= ROLE_COLORS ? (next as RoleSlot) : null);
  }
  return slots;
}

/** The custom properties a role's marks read: `--role`, `--role-soft`, and `--role-border`. */
export function roleStyle(slot: RoleSlot | null | undefined): CSSProperties {
  const vars =
    slot === null || slot === undefined
      ? { "--role": "var(--st-tone-neutral-fg)", "--role-soft": "var(--st-tone-neutral-bg)", "--role-border": "var(--st-tone-neutral-border)" }
      : { "--role": `var(--st-role-${slot})`, "--role-soft": `var(--st-role-${slot}-soft)`, "--role-border": `var(--st-role-${slot}-border)` };
  return vars as CSSProperties;
}
