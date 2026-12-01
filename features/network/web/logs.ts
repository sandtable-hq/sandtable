// A unit's log lines as the tail view shows them, and the unit's token from the core `env` route. Pure.

import type { Env, LogLine } from "@sandtable/model";

/** The tail keeps at most this many lines. */
export const MAX_TAIL_LINES = 500;
/** How often the tail asks for new lines while it follows. */
export const FOLLOW_INTERVAL_MS = 3000;

export type LevelFilter = "all" | "problems";

/** The last `max` lines, oldest first. Lines with the same time keep the daemon's order. */
export function tailOf(lines: readonly LogLine[], max = MAX_TAIL_LINES): LogLine[] {
  const sorted = lines.map((line, index) => ({ line, index })).sort((a, b) => a.line.at.localeCompare(b.line.at) || a.index - b.index);
  return sorted.slice(Math.max(0, sorted.length - max)).map(({ line }) => line);
}

export type LevelTone = "danger" | "warn" | "neutral";

export function levelTone(level: string | null): LevelTone {
  const upper = (level ?? "").toUpperCase();
  if (upper === "ERROR" || upper === "FATAL") return "danger";
  if (upper === "WARN" || upper === "WARNING") return "warn";
  return "neutral";
}

export function filterLines(lines: readonly LogLine[], level: LevelFilter, text: string): LogLine[] {
  const needle = text.trim().toLowerCase();
  return lines.filter((line) => {
    if (level === "problems" && levelTone(line.level) === "neutral") return false;
    return needle === "" || line.text.toLowerCase().includes(needle) || line.host.toLowerCase().includes(needle);
  });
}

/** "12:00:01.250" from an ISO time, without the local time zone, so it reads the same as the daemon's own logs. */
export function logTime(at: string): string {
  const match = /T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)/.exec(at);
  return match?.[1] ?? at;
}

/** Hosts the lines came from, in order of first appearance. */
export function logHosts(lines: readonly LogLine[]): string[] {
  return [...new Set(lines.map((line) => line.host))];
}

/** The lines as plain text, for the clipboard. */
export function logText(lines: readonly LogLine[]): string {
  return lines.map((line) => `${line.at} ${line.host}${line.level ? ` ${line.level}` : ""} ${line.text}`).join("\n");
}

// ---------------------------------------------------------------------------------------------
// Tokens

export interface UnitToken {
  audience: string;
  token: string;
}

/** The unit's admin token from `/api/env`, or null when env does not list the unit yet. */
export function unitToken(env: Env | undefined, unitId: string): UnitToken | null {
  const unit = env?.units.find((u) => u.id === unitId);
  if (!env || !unit || unit.adminToken === "") return null;
  return { audience: env.audience, token: unit.adminToken };
}

/** Enough of a token to tell two apart, never enough to use: "eyJhbG…x9Qk". */
export function maskToken(token: string): string {
  if (token.length <= 12) return "•".repeat(token.length);
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}
