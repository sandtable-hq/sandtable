// A workflow step's card on the board: its size, closed or open on its legs, the counts at its
// bottom, and the words that say what each count and each leg is. Pure, so it is tested under Node.
import type { IconName } from "./icons.ts";

/** A closed card: room for a title of 24 characters, the most a workflow spec allows. */
export const STEP_CARD = { width: 264, height: 108 } as const;
/** An open card is wider, so a leg's verb and its choice fit on one line. */
export const OPEN_STEP_WIDTH = 360;
/** A leg's row on an open card: its title, then what it does. */
export const LEG_ROW = 42;

export interface StepCardLayout {
  width: number;
  height: number;
  /** The top of the first leg's row, when the card is open on its legs. */
  legsTop: number | null;
  /** The rule above the actor and the counts. */
  rule: number;
  /** The line the actor and the counts sit on. */
  footer: number;
}

/** A step's card, closed (0), or open on that many legs. */
export function stepCardLayout(legs: number): StepCardLayout {
  if (legs <= 0) return { width: STEP_CARD.width, height: STEP_CARD.height, legsTop: null, rule: 76, footer: 92 };
  const legsTop = 80;
  const rule = legsTop + legs * LEG_ROW + 4;
  return { width: OPEN_STEP_WIDTH, height: rule + 32, legsTop, rule, footer: rule + 16 };
}

export interface StepCounts {
  conditions?: number | null | undefined;
  legs?: number | null | undefined;
  disclosed?: number | null | undefined;
  seenBy?: number | null | undefined;
}

export interface StepFact {
  icon: IconName;
  count: number;
  /** What the count is, as its tooltip and the step's accessible name say it. */
  label: string;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * A step's counts from right to left, as the card draws them. The legs count is rightmost, because
 * it opens the card on its legs. A count of zero is left out.
 */
export function stepFacts(step: StepCounts): StepFact[] {
  const facts: StepFact[] = [];
  if (step.legs) facts.push({ icon: "workflow", count: step.legs, label: `${counted(step.legs, "leg")} in this step's transaction` });
  if (step.conditions) facts.push({ icon: "filter", count: step.conditions, label: `${counted(step.conditions, "condition")} to match this step` });
  if (step.disclosed) facts.push({ icon: "contract-in", count: step.disclosed, label: `${counted(step.disclosed, "contract")} taken in disclosed` });
  if (step.seenBy) facts.push({ icon: "eye", count: step.seenBy, label: `${counted(step.seenBy, "role")} expected to see it` });
  return facts;
}

export interface LegAction {
  verb: "creates" | "exercises";
  /** The choice, or the template without its module, such as `DepositRequest`. */
  name: string;
}

/** What a leg or a step does, as a verb and a short name. */
export function legAction(kind: "create" | "exercise", action: string | null | undefined): LegAction {
  const name = action ?? "";
  return { verb: kind === "create" ? "creates" : "exercises", name: name.slice(name.lastIndexOf(":") + 1) };
}

/** A list in words: "A", "A and B", "A, B, and C". */
export function inWords(items: readonly string[]): string {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/**
 * A leg as a sentence, for its tooltip and the step's accessible name. Only the step's actor
 * submits the transaction. A leg that acts as another role runs on the authority that role gave by
 * signing a contract the transaction exercises a choice on, so the sentence says where it comes from:
 * "Gate checks the permit: exercises DepositGate_Check as Vault admin. Investor submits the
 * transaction, and Vault admin's authority comes from its signature on a contract the transaction
 * exercises. Seen by Investor and Vault admin."
 */
export function legSentence(
  leg: { title: string; kind: "create" | "exercise"; action?: string | null | undefined },
  actor: string | null,
  submitter: string | null,
  seenBy: readonly string[],
): string {
  const { verb, name } = legAction(leg.kind, leg.action);
  const seen = seenBy.length > 0 ? ` Seen by ${inWords(seenBy)}.` : "";
  if (actor !== null && submitter !== null && actor !== submitter) {
    return `${leg.title}: ${verb} ${name} as ${actor}. ${submitter} submits the transaction, and ${actor}'s authority comes from its signature on a contract the transaction exercises.${seen}`;
  }
  return `${leg.title}: ${[actor, verb, name].filter(Boolean).join(" ")}.${seen}`;
}
