// Memory for the shared processes (PLAN.md section 3, spike findings F9, F13, and F14).
//
// A Canton or Splice JVM holds a live heap of only 110 to 230 MB after a collection, next to 200 to
// 340 MB of class metadata and further fixed overhead. In the shared Canton process each participant
// adds about 100 MB of live heap. In the shared Splice process each app adds almost nothing. Heaps get
// fixed sizes from the number of nodes, with room to collect, and limits leave room for class
// metadata, threads, and compiled code. Heaps sized as a share of the limit grew into that room and
// got containers killed (F9).

import type { Contribution } from "@sandtable/model";

export interface HostMemory {
  heapMiB: number;
  limitMiB: number;
}

// Room above the heap for everything else in the JVM.
const NON_HEAP_MIB = 1536;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// `participants` counts every participant in the process, the SV's included.
export function cantonMemory(participants: number): HostMemory {
  const heapMiB = clamp(640 + 150 * participants, 1024, 4096);
  return { heapMiB, limitMiB: heapMiB + NON_HEAP_MIB };
}

// `apps` counts every Splice app in the process: the SV app, Scan, and every validator app.
export function spliceMemory(apps: number): HostMemory {
  const heapMiB = clamp(640 + 32 * apps, 768, 2048);
  return { heapMiB, limitMiB: heapMiB + NON_HEAP_MIB };
}

// Upstream's JVM options (localnet/resource-constraints.yaml) with the heap replaced.
export function javaOptions(memory: HostMemory): string {
  return `-XX:-UseCompressedOops -Xms512m -Xmx${memory.heapMiB}m -XX:-UseBASE64Intrinsics`;
}

// Pre-flight's estimate: what each unit says it costs. With the sv and validator unit kinds this is
// 4200 MiB plus 300 per validator, slightly above both measurements: 4.7 GB for the SV and three
// validators, 6.9 GB for the SV and ten (PLAN.md section 3).
export function estimateMiB(units: readonly { contribution: Contribution }[]): number {
  return units.reduce((sum, { contribution }) => sum + contribution.memoryMiB, 0);
}
