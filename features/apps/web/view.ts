// What the Apps screen says, kept apart from React so it is tested without a browser.

import type { GlyphShape, Tone } from "@sandtable/ui";
import { CALL_LOG_LIMIT, type AppCall, type AppInfo, type AppList, type ApprovalInfo, type AppStatus, type Review } from "../shared/types.ts";

export const STATUS_TEXT: Readonly<Record<AppStatus, { label: string; tone: Tone; glyph: GlyphShape }>> = {
  serving: { label: "Serving", tone: "ok", glyph: "dot" },
  "not-approved": { label: "Not approved", tone: "warn", glyph: "triangle" },
  waiting: { label: "Waiting", tone: "neutral", glyph: "ring" },
  "no-port": { label: "No port yet", tone: "neutral", glyph: "ring" },
  failed: { label: "Cannot listen", tone: "danger", glyph: "cross" },
};

export function statusText(status: AppStatus): { label: string; tone: Tone; glyph: GlyphShape } {
  return STATUS_TEXT[status];
}

// Whether the app's address is worth opening: its gateway answers.
export function canOpen(app: AppInfo): boolean {
  return app.url !== null && (app.status === "serving" || app.status === "not-approved");
}

// "512 B", "4.2 KiB", "1.3 MiB".
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KiB`;
  const mib = kib / 1024;
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MiB`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

// "12 files, 48 KiB" for an app's UI folder; unknown when it cannot be read.
export function uiSummary(files: number | null, bytes: number | null, links: number): string {
  if (files === null || bytes === null) return "cannot be read";
  const base = `${plural(files, "file")}, ${formatBytes(bytes)}`;
  return links === 0 ? base : `${base}; ${plural(links, "symbolic link")}, never served`;
}

// What approving does, said before the button runs it.
export function approveStatement(review: Pick<Review, "apps" | "dars" | "units">): string[] {
  const lines = [
    review.apps.length === 0
      ? "Records this example's fingerprint as approved. It declares no app, so nothing is served."
      : `Records this example's fingerprint as approved, and lets ${review.apps.length === 1 ? "its app's gateway" : "its apps' gateways"} serve ${review.apps.length === 1 ? "its UI" : "their UIs"} and pass ${review.apps.length === 1 ? "its" : "their"} ledger calls on, acting as the users ${review.apps.length === 1 ? "it declares" : "they declare"}.`,
  ];
  lines.push(
    review.dars.length === 0
      ? "Starts nothing by itself: bringing the network up is a plan of its own, which says what it interrupts first."
      : `Starts nothing by itself: ${review.dars.length === 1 ? "its DAR reaches" : `its ${review.dars.length} DARs reach`} the validators when the network is brought up, in a plan of its own that says what it interrupts first.`,
  );
  lines.push("If any file of the example changes later, its apps stop being served until you approve it again.");
  return lines;
}

// The line that says where the approval stands.
export function approvalSummary(approval: ApprovalInfo, now: number): { tone: Tone; title: string; body: string | null } {
  switch (approval.state) {
    case "approved":
      return { tone: "ok", title: "Approved", body: approval.approvedAt === null ? null : `You approved this example ${ago(approval.approvedAt, now)}.` };
    case "not-approved":
      return { tone: "warn", title: "Not approved yet", body: "Nothing of this example is served until you review it and approve it." };
    case "changed":
      return {
        tone: "warn",
        title: "Changed since you approved it",
        body: `${changedText(approval.changed)} Its apps are not served until you approve it again.`,
      };
    case "unknown":
      return { tone: "unknown", title: "Approval unknown", body: approval.problem ?? "The approval on record cannot be read, so nothing is served." };
  }
}

export function changedText(changed: readonly string[]): string {
  if (changed.length === 0) return "A file it names cannot be read now.";
  const shown = changed.slice(0, 4);
  const rest = changed.length - shown.length;
  return `What changed: ${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}.`;
}

// "just now", "5 minutes ago", "on 2026-12-01".
export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `on ${iso.slice(0, 10)}`;
}

// The review needs the person's attention: it is not approved as it is now.
export function needsReview(list: Pick<AppList, "approval">): boolean {
  return list.approval.state !== "approved";
}

// Short form of a sha256 for display, never for comparisons.
export function shortHash(hash: string): string {
  return hash.slice(0, 12);
}

// ---------------------------------------------------------------------------------------------
// The call log

/** "Hello:Token" for "#sandtable-hello:Hello:Token" or "<package id>:Hello:Token". */
export function templateName(templateId: string): string {
  const parts = templateId.split(":");
  return parts.length >= 3 ? parts.slice(-2).join(":") : templateId;
}

/** "Create Hello:Token", "Hello:Token · Offer", or several commands joined. Null for a call that submitted none. */
export function commandsText(commands: AppCall["commands"]): string | null {
  if (commands === null || commands.length === 0) return null;
  return commands
    .map((command) => (command.choice === null ? `create ${templateName(command.templateId)}` : `${templateName(command.templateId)} · ${command.choice}`))
    .join(", ");
}

/** How a call ended: a word, a tone, and a shape. */
export function callStatus(call: Pick<AppCall, "status" | "error" | "websocket">): { label: string; tone: Tone; glyph: GlyphShape } {
  if (call.status === null) return { label: "no answer", tone: "unknown", glyph: "question" };
  if (call.error?.code === "node-unreachable") return { label: `${call.status} unreachable`, tone: "danger", glyph: "cross" };
  if (call.error?.source === "gateway") return { label: `${call.status} refused`, tone: "danger", glyph: "cross" };
  if (call.status >= 400) return { label: `${call.status} failed`, tone: "danger", glyph: "cross" };
  if (call.websocket && call.status === 101) return { label: "stream", tone: "ok", glyph: "dot" };
  return { label: String(call.status), tone: "ok", glyph: "dot" };
}

/** "120 ms", "1.4 s", "2 min". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** The time of day a call arrived, "14:03:27", in the browser's time zone. */
export function callTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
}

/** The transaction's tree on the ledger screen, as section 1 of the A3 contract names it. */
export function updatePath(unit: string, updateId: string): string {
  return `/ledger/units/${encodeURIComponent(unit)}/updates/${encodeURIComponent(updateId)}`;
}

/** Adds a call that arrived as an event to the calls read before, newest first, CALL_LOG_LIMIT per app. */
export function withCall(calls: readonly AppCall[] | undefined, call: AppCall): AppCall[] {
  const known = calls ?? [];
  if (known.some((item) => item.seq === call.seq)) return [...known];
  const next = [call, ...known].sort((a, b) => b.seq - a.seq);
  let kept = 0;
  return next.filter((item) => item.app !== call.app || ++kept <= CALL_LOG_LIMIT);
}

/** The calls of one app, newest first. */
export function callsOf(calls: readonly AppCall[], app: string): AppCall[] {
  return calls.filter((call) => call.app === app);
}
