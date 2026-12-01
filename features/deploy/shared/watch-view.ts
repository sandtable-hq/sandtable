// The words and states of the Watch tab, from watch mode's status. Pure, so it runs and is tested
// under Node, like view.ts.

import { joinNames, shortId, type Glyph, type Tone } from "./view.ts";
import {
  refusalText,
  type WatchBuild,
  type WatchBumpOffer,
  type WatchedDar,
  type WatchRefusal,
  type WatchStatus,
  type WatchTrigger,
  type WatchUnitResult,
} from "./watch.ts";

export interface BadgeView {
  tone: Tone;
  glyph: Glyph;
  word: string;
}

// Every validator the watched DARs go to, in the order the spec names them.
export function watchedValidators(status: WatchStatus): string[] {
  return [...new Set(status.dars.filter((dar) => dar.project !== null).flatMap((dar) => dar.on))];
}

export function watchHeadline(status: WatchStatus): { badge: BadgeView; text: string } {
  const watched = status.dars.filter((dar) => dar.project !== null && (status.on ? dar.problem === null : true));
  const projects = [...new Set(watched.map((dar) => dar.project?.dir ?? ""))];
  const where = projects.length === 1 ? `the Daml project in ${projects[0]}` : `${projects.length} Daml projects`;
  const to = joinNames(watchedValidators(status));
  if (status.on) {
    const busy = status.dars.some((dar) => dar.activity === "building" || dar.activity === "uploading");
    return {
      badge: busy ? { tone: "busy", glyph: "spinner", word: "Building" } : { tone: "ok", glyph: "dot", word: "On" },
      text:
        watched.length === 0
          ? "Watch mode is on, and nothing can be watched any more. Turn it off and on again."
          : `Watching ${where}. When a source changes, Sandtable builds it with dpm and uploads the DAR to ${to}.`,
    };
  }
  if (watched.length === 0)
    return { badge: { tone: "neutral", glyph: "ring", word: "Off" }, text: "Watch mode is off, and no seed DAR has a Daml project it can find." };
  return {
    badge: { tone: "neutral", glyph: "ring", word: "Off" },
    text: `Watch mode is off. Turned on, it builds ${where} with dpm whenever a source changes, and uploads the DAR to ${to}.`,
  };
}

// What turning watch mode on does, said before it runs.
export function describeWatchStart(status: WatchStatus): string {
  const dpm = status.dpm.found ? `dpm (${status.dpm.path})` : "dpm";
  const dars = status.dars.filter((dar) => dar.project !== null);
  const files = joinNames(dars.map((dar) => dar.dar));
  return `After every change to the Daml sources, runs ${dpm} on this machine, writes ${files || "the seed DAR"}, and uploads and vets it on ${joinNames(watchedValidators(status)) || "the validators the spec names"}. Uploading adds packages and interrupts nothing; the spec is not changed. A failed build uploads nothing. Watch mode stays on until you turn it off or Sandtable stops.`;
}

export function activityView(dar: WatchedDar, on: boolean): BadgeView {
  // A DAR built elsewhere, such as a dependency, has no project here: nothing is wrong with it.
  if (dar.project === null) return { tone: "neutral", glyph: "ring", word: "no project" };
  if (on && dar.problem !== null) return { tone: "warn", glyph: "triangle", word: "not watched" };
  if (!on) return { tone: "neutral", glyph: "ring", word: "off" };
  switch (dar.activity) {
    case "waiting":
      return { tone: "busy", glyph: "half", word: "change seen" };
    case "queued":
      return { tone: "busy", glyph: "half", word: "queued" };
    case "building":
      return { tone: "busy", glyph: "spinner", word: "building" };
    case "uploading":
      return { tone: "busy", glyph: "spinner", word: "uploading" };
    default:
      return { tone: "ok", glyph: "dot", word: "watching" };
  }
}

// What counts as a source of the project, for a person.
export function sourcesText(dar: WatchedDar): string {
  const project = dar.project;
  if (project === null) return "";
  return project.source === "." ? "daml.yaml and every .daml file in the folder" : `daml.yaml and the .daml files in ${project.source}/`;
}

export function triggerText(trigger: WatchTrigger): string {
  if (trigger.kind === "request") return "Built on request";
  const files = trigger.more > 0 ? [...trigger.files, `${trigger.more} more`] : trigger.files;
  return `After ${joinNames(files)} changed`;
}

export function durationText(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

export function buildView(build: WatchBuild): BadgeView {
  switch (build.outcome) {
    case null:
      return { tone: "busy", glyph: "spinner", word: build.sha256 === null ? "building" : "uploading" };
    case "uploaded":
      return { tone: "ok", glyph: "dot", word: "uploaded" };
    case "partly-uploaded":
      return { tone: "warn", glyph: "half", word: "partly uploaded" };
    case "upload-failed":
      return { tone: "danger", glyph: "cross", word: "not uploaded" };
    case "build-failed":
      return { tone: "danger", glyph: "cross", word: "build failed" };
    case "no-validators":
      return { tone: "warn", glyph: "triangle", word: "not uploaded" };
    case "cancelled":
      return { tone: "neutral", glyph: "square", word: "stopped" };
  }
}

// One validator's answer to a build's upload, in a few words. What a refusal means is said once for
// the build (refusalsOf), and what the node said in full is in `said`.
export function unitResultView(unit: WatchUnitResult): { badge: BadgeView; detail: string; said: string | null } {
  if (unit.outcome === "uploaded") {
    const vetted = unit.vetting === null ? null : unit.vetting.every((entry) => entry.vetted === entry.of) && unit.vetting.length > 0;
    const detail =
      unit.vetting === null
        ? `Uploaded. Vetting unknown: ${unit.vettingUnknown ?? "not read"}.`
        : vetted
          ? "Uploaded and vetted."
          : unit.vetting.length === 0
            ? "Uploaded, and not vetted on any synchronizer yet."
            : `Uploaded. ${unit.vetting.map((entry) => `${entry.vetted} of ${entry.of} packages vetted on ${shortId(entry.synchronizerId)}`).join("; ")}.`;
    return { badge: { tone: vetted === false ? "warn" : "ok", glyph: "dot", word: "uploaded" }, detail, said: null };
  }
  const code = unit.code === null ? "" : ` (${unit.code})`;
  const said = `${unit.message}${code}`;
  if (unit.refusal === "same-version")
    return { badge: { tone: "danger", glyph: "cross", word: "refused" }, detail: `Has this name and version with other contents${code}.`, said };
  if (unit.refusal === "not-upgrade")
    return { badge: { tone: "danger", glyph: "cross", word: "refused" }, detail: `Not a valid upgrade of the version it has${code}.`, said };
  const word = unit.reason === "rejected" ? "refused" : "failed";
  const retry = unit.mayHaveUploaded ? " The node may have taken it; the next build uploads it again, which is safe." : "";
  return { badge: { tone: "danger", glyph: "cross", word }, detail: `${said}.${retry}`, said: null };
}

// What the build's refusals mean and what to do, once per kind of refusal. The build's summary says
// which validators refused.
export function refusalsOf(build: WatchBuild): { refusal: WatchRefusal; text: string }[] {
  const kinds: WatchRefusal[] = ["same-version", "not-upgrade"];
  return kinds.flatMap((refusal) => {
    const units = build.units.filter((unit) => unit.refusal === refusal).map((unit) => unit.unit);
    return units.length === 0 ? [] : [{ refusal, text: refusalText(refusal, build.bump) }];
  });
}

// Where to see who vetted a package: the topology screen's vetting view, filtered to it.
export function packageHref(packageId: string): string {
  return `/topology/vetting?package=${encodeURIComponent(packageId)}`;
}

// Whether a build's bump offer still applies: daml.yaml still says the version it would change.
export function bumpApplies(offer: WatchBumpOffer | null, dar: WatchedDar | undefined): offer is WatchBumpOffer {
  return offer !== null && dar?.project !== null && dar?.project !== undefined && dar.project.version === offer.from;
}

export function describeBump(offer: WatchBumpOffer, on: boolean): string {
  const then = on
    ? "Watch mode sees daml.yaml change, builds the package with the new version, and uploads it."
    : "Watch mode is off: turn it on, or build with dpm yourself, to upload the new version.";
  return `Writes version ${offer.to} in place of ${offer.from} in ${offer.file}. Nothing else in the file changes, and the DAR keeps its file name, so the spec stays as it is. ${then}`;
}
