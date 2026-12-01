// What the guide panel says and where its links go, kept apart from React so it is tested without a
// browser.

import { parseGuide, resolveGuideLink, type GuideLink, type ParsedGuide } from "../shared/guide.ts";
import type { GuideAnswer, GuideChange, GuideMark } from "../shared/types.ts";
import { ago, plural } from "./view.ts";

export interface StepView {
  id: string;
  title: string;
  index: number;
  mark: GuideMark | null;
  changes: GuideChange[];
  current: boolean;
}

export interface GuideView {
  guide: ParsedGuide;
  steps: StepView[];
}

/** The guide's tree and its steps with their marks. Null when the answer holds no text. */
export function guideView(answer: GuideAnswer): GuideView | null {
  if (answer.source === null) return null;
  const guide = parseGuide(answer.source);
  return {
    guide,
    steps: guide.steps.map((step, index) => ({
      id: step.id,
      title: step.title,
      index,
      mark: answer.marks[step.id] ?? null,
      changes: answer.changes[step.id] ?? [],
      current: answer.current === step.id,
    })),
  };
}

/** The step to show open when the panel opens: the current one, else the first not started, else the first. */
export function initialOpenStep(steps: readonly StepView[]): string | null {
  return steps.find((step) => step.current)?.id ?? steps.find((step) => step.mark === null)?.id ?? steps[0]?.id ?? null;
}

/** Where a link of a step goes, with `since=step` replaced by the step's marks. */
export function linkOf(href: string, step: Pick<StepView, "mark"> | null, apps: GuideAnswer["apps"]): GuideLink {
  return resolveGuideLink(href, step?.mark?.offsets ?? null, apps);
}

/** "Started 5 minutes ago", or "Not started". */
export function stepStatus(step: Pick<StepView, "mark">, now: number): string {
  return step.mark === null ? "Not started" : `Started ${ago(step.mark.at, now)}`;
}

/** The ledger updates list of a unit after a mark: section 1 of the A3 contract. */
export function updatesAfterPath(unit: string, after: number): string {
  return `/ledger/units/${encodeURIComponent(unit)}?after=${after}`;
}

/** "2 updates since offset 41", "at least 1000 updates", "no updates yet", or why it is not known. */
export function changeText(change: GuideChange): string {
  if (change.lag === "unknown") return "unknown: no collector reads it now";
  const count = change.updates === 0 && !change.atLeast ? "no updates yet" : `${change.atLeast ? "at least " : ""}${plural(change.updates, "update")}`;
  const lag = change.lag === null ? "" : ` (its collector is ${change.lag})`;
  return `${count}${lag}`;
}

/** What starting a step does, said on its button's description. */
export const START_STATEMENT =
  "Starting a step records the offset each validator has reached, so its links show what happens after it. Opening a step starts it the first time.";
