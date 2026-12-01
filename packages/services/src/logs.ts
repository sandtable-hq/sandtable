// Log lines from a unit's hosts (PLAN.md section 6.8). In the shared layout one host runs many units,
// so a line is attributed to the unit whose id it names, and a unit's logs are the lines of its
// hosts attributed to it. The sv unit also gets the lines no validator claims.

import type { LogLine } from "@sandtable/model";

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s*/;
const LEVEL = /\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b/;

// Ids with no letter, digit, or hyphen next to them, so "bank-a" does not match "bank-ab".
function mentions(text: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9-])${escaped}([^a-z0-9-]|$)`).test(text);
}

export function parseLogLine(text: string, host: string, unitIds: string[], fallbackAt: string): LogLine {
  const stamp = TIMESTAMP.exec(text);
  const level = LEVEL.exec(text);
  // Longer ids first, though the boundaries already keep one id from matching inside another.
  const unit = [...unitIds].sort((a, b) => b.length - a.length).find((id) => mentions(text, id)) ?? null;
  return {
    at: stamp?.[1] !== undefined ? stamp[1].replace(" ", "T").replace(",", ".") : fallbackAt,
    host,
    unit,
    level: level?.[1] === "WARNING" ? "WARN" : (level?.[1] ?? null),
    text: stamp !== null ? text.slice(stamp[0].length) : text,
  };
}

// The lines for one unit: those attributed to it, and for the sv unit also those nobody claims.
export function linesFor(lines: LogLine[], unit: string, isSv: boolean): LogLine[] {
  return lines.filter((line) => line.unit === unit || (isSv && line.unit === null));
}
