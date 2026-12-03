// The memory model of the shared layout (PLAN.md section 3): 4200 MiB for the SV and the shared
// overhead, plus 300 MiB per running validator. Pure, so the server, the CLI, and the screen give the
// same number.
//
// The daemon's pre-flight is what decides before anything starts. This is the estimate a person sees
// before asking for a change, against the memory Docker has.

import type { MemoryUse, NetworkSnapshot, UnitSnapshot } from "@sandtable/model";

export const SV_AND_SHARED_MIB = 4200;
export const PER_VALIDATOR_MIB = 300;

// Above this share of Docker's memory the estimate still fits, but leaves little room.
export const TIGHT_SHARE = 0.85;

// fits: at most TIGHT_SHARE of Docker's memory. tight: above that, but within it. exceeds: more than
// Docker has, so pre-flight refuses or warns, according to its setting. unknown: Docker's memory
// cannot be read right now, so nothing is claimed.
export const PREFLIGHT_MEMORY_VERDICTS = ["fits", "tight", "exceeds", "unknown"] as const;
export type PreflightMemoryVerdict = (typeof PREFLIGHT_MEMORY_VERDICTS)[number];

export interface MemoryEstimateReport {
  // Running validators in the network the estimate is for.
  validators: number;
  // Running validators now.
  runningValidators: number;
  estimateMiB: number;
  // What Docker has and what the network uses now. Null when they cannot be read.
  dockerMiB: number | null;
  usedMiB: number | null;
  verdict: PreflightMemoryVerdict;
  // One sentence for people.
  message: string;
}

export function estimateNetworkMiB(runningValidators: number): number {
  return SV_AND_SHARED_MIB + PER_VALIDATOR_MIB * Math.max(0, Math.floor(runningValidators));
}

// A validator is in the running configuration while its intent is running or offline, whatever its
// status: one that is joining, failed, offline, or not in the spec any more still has a place in the
// shared processes. Only a parked one has none.
export function isRunningValidator(unit: Pick<UnitSnapshot, "kind" | "intent" | "status">): boolean {
  return unit.kind === "validator" && unit.intent !== "stopped" && unit.status !== "departed";
}

export function runningValidators(network: Pick<NetworkSnapshot, "units">): number {
  return network.units.filter(isRunningValidator).length;
}

export function preflightVerdict(estimateMiB: number, memory: MemoryUse | null): PreflightMemoryVerdict {
  if (memory === null || !Number.isFinite(memory.dockerMiB) || memory.dockerMiB <= 0) return "unknown";
  if (estimateMiB > memory.dockerMiB) return "exceeds";
  return estimateMiB > memory.dockerMiB * TIGHT_SHARE ? "tight" : "fits";
}

function gib(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GiB`;
}

function validatorCount(count: number): string {
  return count === 1 ? "1 validator" : `${count} validators`;
}

// The estimate for a network with `validators` running validators, against what the snapshot says
// Docker has.
export function estimateReport(network: Pick<NetworkSnapshot, "units" | "memory">, validators: number): MemoryEstimateReport {
  const estimateMiB = estimateNetworkMiB(validators);
  const verdict = preflightVerdict(estimateMiB, network.memory);
  const dockerMiB = verdict === "unknown" ? null : (network.memory?.dockerMiB ?? null);
  const what = `The SV and ${validatorCount(validators)} need about ${gib(estimateMiB)}`;
  const messages: Record<PreflightMemoryVerdict, string> = {
    fits: `${what} of the ${gib(dockerMiB ?? 0)} Docker has.`,
    tight: `${what} of the ${gib(dockerMiB ?? 0)} Docker has. That fits, but leaves little room.`,
    exceeds: `${what}, more than the ${gib(dockerMiB ?? 0)} Docker has. Pre-flight refuses or warns, depending on its setting.`,
    unknown: `${what}. Docker's memory cannot be read right now, so it is unknown whether that fits.`,
  };
  return {
    validators,
    runningValidators: runningValidators(network),
    estimateMiB,
    dockerMiB,
    usedMiB: network.memory?.usedMiB ?? null,
    verdict,
    message: messages[verdict],
  };
}
