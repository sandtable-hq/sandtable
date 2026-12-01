// Memory figures as people read them. Pure, so it is tested without a browser.

import type { MemoryUse } from "@sandtable/model";

/** Memory in GiB with one decimal, the unit Docker Desktop shows. */
export function formatMiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GiB`;
}

/** `value / max`, clamped to 0..1. A max of zero or less counts as full. */
export function shareOf(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 1;
  return Math.min(1, Math.max(0, value / max));
}

/** "5.4 GiB of 7.7 GiB available to Docker (70%)." */
export function describeMemoryUse(use: MemoryUse): string {
  const percent = Math.round(shareOf(use.usedMiB, use.dockerMiB) * 100);
  return `${formatMiB(use.usedMiB)} of ${formatMiB(use.dockerMiB)} available to Docker (${percent}%).`;
}

/** One host's memory: "1.9 GiB of 4.0 GiB", "1.9 GiB, no limit", or "unknown" when the reading failed. */
export function describeHostMemory(memoryMiB: number | null, limitMiB: number | null): string {
  if (memoryMiB === null) return "unknown";
  return limitMiB === null ? `${formatMiB(memoryMiB)}, no limit` : `${formatMiB(memoryMiB)} of ${formatMiB(limitMiB)}`;
}

/** Above this share of the available memory, meters turn to the warning tone. */
export const HIGH_MEMORY_SHARE = 0.85;
