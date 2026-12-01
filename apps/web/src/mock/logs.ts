// Log lines the mock daemon serves for a unit: a few minutes of made-up lines from each shared
// process the unit runs in, one every few seconds, so the tail view has new lines to follow. The text
// is invented for the mock. It is not Canton, Splice, or Postgres output.

import type { LogLine, UnitSnapshot } from "@sandtable/model";

const PERIOD_MS = 2500;
const LINES = 120;

const MESSAGES: Readonly<Record<string, readonly string[]>> = {
  canton: ["{unit}: health check passed", "{unit}: Ledger API answered a request", "{unit}: connected to the synchronizer", "{unit}: indexed new updates"],
  splice: ["{unit}: validator app automation ran", "{unit}: wallet automation is idle", "{unit}: read the traffic balance", "{unit}: Scan answered"],
  postgres: ["{unit}: checkpoint complete", "{unit}: autovacuum finished", "{unit}: connection pool within its limit"],
};

/** The lines for one unit, oldest first. A unit that runs nowhere has none. */
export function mockLogLines(unit: UnitSnapshot, now: Date): LogLine[] {
  if (unit.hosts.length === 0) return [];
  const last = Math.floor(now.getTime() / PERIOD_MS);
  const troubled = unit.status === "degraded" || unit.status === "failed";
  const lines: LogLine[] = [];
  for (let tick = last - LINES + 1; tick <= last; tick++) {
    const host = unit.hosts[tick % unit.hosts.length] ?? "canton";
    const at = new Date(tick * PERIOD_MS).toISOString();
    if (tick % 29 === 0) {
      // A line of the shared process that names no unit.
      lines.push({ at, host, unit: null, level: "INFO", text: `${host}: memory after collection within its limit` });
      continue;
    }
    if (troubled && tick % 7 === 0) {
      lines.push({ at, host, unit: unit.id, level: unit.status === "failed" ? "ERROR" : "WARN", text: unit.statusDetail ?? `${unit.id}: a probe failed` });
      continue;
    }
    const messages = MESSAGES[host] ?? MESSAGES.canton ?? [];
    const text = (messages[tick % messages.length] ?? "{unit}: running").replace("{unit}", unit.id);
    lines.push({ at, host, unit: unit.id, level: tick % 11 === 0 ? "DEBUG" : "INFO", text });
  }
  return lines;
}
