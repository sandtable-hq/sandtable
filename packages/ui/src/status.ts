// How the kit presents observed statuses and unit activities. The vocabularies themselves
// (OBSERVED_STATUSES, UNIT_STATUSES, HOST_STATUSES, UNIT_ACTIVITIES) come from
// @sandtable/model. This file holds only the words, tones, and shapes the kit draws.

import { OBSERVED_STATUSES, UNIT_ACTIVITIES, type ObservedStatus, type UnitActivity } from "@sandtable/model";

/** Color family. Every tone has a foreground, a soft background, and a border token in theme.css. */
export type Tone = "ok" | "busy" | "warn" | "danger" | "neutral" | "attention" | "unknown";

/** A small shape drawn next to the label, so a status never depends on color alone. */
export type GlyphShape = "dot" | "ring" | "half" | "square" | "triangle" | "cross" | "diamond" | "spinner" | "question" | "struck";

export interface StatusPresentation {
  label: string;
  tone: Tone;
  glyph: GlyphShape;
  /** What the status means, from PLAN.md section 7.3. */
  meaning: string;
  /** True while an operation is in progress for the unit. */
  busy: boolean;
}

const PRESENTATION: Record<ObservedStatus, StatusPresentation> = {
  absent: {
    label: "absent",
    tone: "neutral",
    glyph: "ring",
    meaning: "In the spec, but nothing is created yet.",
    busy: false,
  },
  creating: {
    label: "creating",
    tone: "busy",
    glyph: "spinner",
    meaning: "An operation is creating it.",
    busy: true,
  },
  joining: {
    label: "joining",
    tone: "busy",
    glyph: "spinner",
    meaning: "An operation is joining it to the network.",
    busy: true,
  },
  removing: {
    label: "removing",
    tone: "busy",
    glyph: "spinner",
    meaning: "An operation is removing it.",
    busy: true,
  },
  running: {
    label: "running",
    tone: "ok",
    glyph: "dot",
    meaning: "Containers are up and node probes pass.",
    busy: false,
  },
  degraded: {
    label: "degraded",
    tone: "warn",
    glyph: "half",
    meaning: "Containers are up, but a probe fails.",
    busy: false,
  },
  stopped: {
    label: "stopped",
    tone: "neutral",
    glyph: "square",
    meaning: "Not running, as its intent says.",
    busy: false,
  },
  interrupted: {
    label: "interrupted",
    tone: "danger",
    glyph: "triangle",
    meaning: "Not running, though its intent is running. A crash, an out-of-memory kill, or a Docker restart causes this.",
    busy: false,
  },
  failed: {
    label: "failed",
    tone: "danger",
    glyph: "cross",
    meaning: "An operation step failed and needs a retry or a decision.",
    busy: false,
  },
  orphaned: {
    label: "orphaned",
    tone: "attention",
    glyph: "diamond",
    meaning: "Exists, but is no longer in the spec.",
    busy: false,
  },
  stray: {
    label: "stray",
    tone: "attention",
    glyph: "diamond",
    meaning: "Running, though its intent is stopped. Something other than Sandtable started it.",
    busy: false,
  },
  departed: {
    label: "departed",
    tone: "neutral",
    glyph: "struck",
    meaning: "Removed. Its license, topology transactions, and party hostings remain on the synchronizer.",
    busy: false,
  },
  unknown: {
    label: "unknown",
    tone: "unknown",
    glyph: "question",
    meaning: "Cannot be determined right now, because Docker or the node could not be reached.",
    busy: false,
  },
};

export function presentStatus(status: ObservedStatus): StatusPresentation {
  return PRESENTATION[status];
}

export function isObservedStatus(value: unknown): value is ObservedStatus {
  return typeof value === "string" && (OBSERVED_STATUSES as readonly string[]).includes(value);
}

/**
 * Turns whatever a reader returned into a status. Anything unrecognized is
 * `unknown`, never `absent`: a failed or unexpected read must not look like a
 * missing node.
 */
export function toObservedStatus(value: unknown): ObservedStatus {
  return isObservedStatus(value) ? value : "unknown";
}

export interface ActivityPresentation {
  label: string;
  tone: Tone;
  glyph: GlyphShape;
  meaning: string;
}

const ACTIVITY_PRESENTATION: Record<UnitActivity, ActivityPresentation> = {
  restarting: {
    label: "restarting",
    tone: "busy",
    glyph: "spinner",
    meaning:
      "The shared processes it runs in are restarting for a plan, so it is away for a minute or two. The status next to it is the one it had before the restart.",
  },
};

/** What is happening to a unit right now, shown next to its status. */
export function presentActivity(activity: UnitActivity): ActivityPresentation {
  return ACTIVITY_PRESENTATION[activity];
}

export function isUnitActivity(value: unknown): value is UnitActivity {
  return typeof value === "string" && (UNIT_ACTIVITIES as readonly string[]).includes(value);
}

export interface GlyphPart {
  /** Path data in a 12 by 12 box. */
  d: string;
  mode: "fill" | "stroke" | "dashed";
}

const CIRCLE_4 = "M6 2a4 4 0 1 1 0 8a4 4 0 1 1 0-8z";
const CIRCLE_3_5 = "M6 2.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7z";

const GLYPHS: Record<GlyphShape, readonly GlyphPart[]> = {
  dot: [{ d: CIRCLE_4, mode: "fill" }],
  ring: [{ d: CIRCLE_3_5, mode: "stroke" }],
  half: [
    { d: CIRCLE_3_5, mode: "stroke" },
    { d: "M6 2.5a3.5 3.5 0 0 0 0 7z", mode: "fill" },
  ],
  square: [{ d: "M2.5 2.5h7v7h-7z", mode: "fill" }],
  triangle: [{ d: "M6 1.5l4.75 8.5h-9.5z", mode: "fill" }],
  cross: [{ d: "M3 3l6 6M9 3l-6 6", mode: "stroke" }],
  diamond: [{ d: "M6 1.5l4.5 4.5l-4.5 4.5l-4.5-4.5z", mode: "fill" }],
  spinner: [{ d: "M6 2a4 4 0 1 1 -4 4", mode: "stroke" }],
  question: [{ d: CIRCLE_3_5, mode: "dashed" }],
  // A ring with a line through it: was here, is gone.
  struck: [{ d: `${CIRCLE_3_5}M2 10L10 2`, mode: "stroke" }],
};

export function glyphParts(shape: GlyphShape): readonly GlyphPart[] {
  return GLYPHS[shape];
}
