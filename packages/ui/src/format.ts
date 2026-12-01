// Small text helpers the components share. Pure, so they are tested without a browser.

/**
 * Keeps the start and the end of a long id and puts an ellipsis in the middle:
 * "participant::1220abcd…9f3e". Ids, offsets, and hashes differ at both ends, so
 * cutting only the end would make different values look the same.
 */
export function truncateMiddle(value: string, head = 10, tail = 6): string {
  const keep = Math.max(0, Math.floor(head)) + Math.max(0, Math.floor(tail));
  // Cutting must save at least two characters, or the ellipsis costs more than it hides.
  if (value.length <= keep + 2) return value;
  return `${value.slice(0, Math.max(0, Math.floor(head)))}…${tail > 0 ? value.slice(-Math.floor(tail)) : ""}`;
}

/** "45s", "2m 05s", "1h 02m": how long something has run. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
