// What the Examples screen says, kept apart from React so it is tested without a browser.

import type { Tone } from "@sandtable/ui";
import type { ExampleList, PreparedExample, RecentExampleInfo, Review } from "../shared/types.ts";
import { ago } from "./view.ts";

// The two views of the Apps screen, by the path below its base.
export const APPS_VIEWS = [
  { id: "example", path: "", label: "This example" },
  { id: "examples", path: "/examples", label: "Examples" },
] as const;
export type AppsView = (typeof APPS_VIEWS)[number]["id"];

export function viewOf(rest: string): AppsView {
  return rest === "/examples" || rest.startsWith("/examples/") ? "examples" : "example";
}

// Said wherever the screen offers another example: what switching takes.
export const ONE_NETWORK_AT_A_TIME =
  "One network runs at a time. To switch, stop this one with Ctrl-C in the terminal running sandtable open, then run the other example's command there.";

// The last part of a folder, for an example whose spec named no network.
export function folderName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
}

export interface RecentRow {
  key: string;
  name: string;
  // "opened 5 minutes ago", "fetched 2 hours ago, not opened yet".
  when: string;
  // Where it came from, when that is not the folder itself.
  source: string | null;
  folder: string;
  command: string;
  current: boolean;
  // Its folder is gone: its command would fail.
  missing: boolean;
}

export function recentRows(list: Pick<ExampleList, "examples">, now: number): RecentRow[] {
  return list.examples.map((example: RecentExampleInfo) => ({
    key: example.folder,
    name: example.network ?? folderName(example.folder),
    when: example.event === "opened" ? `opened ${ago(example.at, now)}` : `fetched ${ago(example.at, now)}, not opened yet`,
    source: example.source === example.folder ? null : example.source,
    folder: example.folder,
    command: example.command,
    current: example.current,
    missing: !example.exists,
  }));
}

// What the field takes, said under it.
export function sourceHint(home: string | null): string {
  const where = home === null ? "your Sandtable home" : `${home}/examples`;
  return `A git URL, which can end in #<branch or tag>; an https URL of a sandtable.json; a folder on this machine; or hello, the example that ships with Sandtable. URLs are cloned or downloaded, and hello is copied, into ${where}. Nothing starts.`;
}

// The result of preparing, in a sentence: what was done, and where the example stands.
export function preparedSummary(prepared: PreparedExample): { tone: Tone; title: string; body: string } {
  if (prepared.folder === null) return { tone: "danger", title: "Not prepared", body: prepared.problems[0]?.message ?? "It could not be fetched." };
  const where = prepared.folder;
  const done: Record<NonNullable<PreparedExample["how"]>, string> = {
    "in-place": `Read in place, in ${where}.`,
    cloned: `Cloned with your git into ${where}.`,
    downloaded: `Downloaded into ${where}.`,
    copied: `Copied from the examples that ship with Sandtable into ${where}.`,
    reused: `Found in ${where}, as it was.`,
    updated: `Updated in ${where}.`,
  };
  const how = prepared.how === null ? `In ${where}.` : done[prepared.how];
  if (prepared.current) return { tone: "neutral", title: "This is the example open now", body: `${how} It is the one this Sandtable serves.` };
  if (prepared.problems.length > 0)
    return { tone: "warn", title: "Prepared, with problems", body: `${how} Opening it stops on the problems below until they are fixed.` };
  const approval = prepared.review?.approval.state;
  const asked =
    approval === "approved"
      ? "You approved it before, and it has not changed since."
      : approval === "changed"
        ? "It changed since you approved it: opening it asks again."
        : "Opening it shows this review and asks you to approve it.";
  return { tone: "ok", title: "Ready to open", body: `${how} ${asked}` };
}

// The approval line of a prepared example's review, which is read only.
export function preparedApproval(review: Pick<Review, "approval">): string {
  switch (review.approval.state) {
    case "approved":
      return "Approved before, as it is now.";
    case "changed":
      return "Approved before, and changed since.";
    case "not-approved":
      return "Not approved yet: opening it asks.";
    case "unknown":
      return review.approval.problem ?? "Whether it is approved is unknown.";
  }
}
