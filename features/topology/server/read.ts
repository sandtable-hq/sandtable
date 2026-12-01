// Reads what the topology views need from the nodes, through the NodeAccess the module receives.
// Every call is made as an explicit actor and bounded by a timeout. A call that fails, or does not
// answer in time, is recorded with why, so the views can show unknown instead of absent.

import {
  NodeError,
  type Actor,
  type LedgerApi,
  type NetworkSnapshot,
  type PackageRef,
  type ServerContext,
  type UnitSnapshot,
  type VettingEntry,
} from "@sandtable/model";
import type { ReadOutcome } from "../shared/index.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; outcome: ReadOutcome };

export interface UnitReading {
  unit: string;
  // From the node. Null when it was not read or did not answer.
  participantId: string | null;
  parties: Result<{ party: string; local: boolean }[]>;
  packages: Result<PackageRef[]>;
}

export interface VettingReading {
  unit: string;
  result: Result<VettingEntry[]>;
}

export interface AliasRecord {
  unit: string;
  alias: string;
  party: string;
  // Whether the spec declares the alias on that unit. Null when the spec could not be read.
  inSpec: boolean | null;
}

export interface TopologyReading {
  readAt: string;
  network: NetworkSnapshot;
  aliases: AliasRecord[];
  // One per unit with a participant, in network order. Units that are not running are included,
  // with "not-running" outcomes.
  units: UnitReading[];
  // In the order they were tried.
  vetting: VettingReading[];
}

export interface ReadOptions {
  actor: Actor;
  callTimeoutMs: number;
  // How many participants must answer for vetting: one to read from, one to check against.
  vettingSources: number;
  now: () => number;
}

// Statuses that mean the unit's node is not up, so it is not asked.
const NOT_UP: ReadonlySet<string> = new Set(["absent", "creating", "removing", "stopped", "departed"]);

export function hasParticipant(unit: UnitSnapshot): boolean {
  return unit.kind === "sv" || unit.kind === "validator";
}

// How a failed call is reported. NodeError carries a reason (model, nodes.ts). It is recognized by
// its shape as well as its class, in case two copies of the model are ever loaded.
export function outcomeOf(error: unknown): ReadOutcome {
  if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "NodeError") {
    const { reason, message } = error as { reason?: unknown; message?: unknown };
    const text = typeof message === "string" ? message : String(message);
    if (reason === "unreachable") return { state: "unreachable", detail: text };
    if (reason === "unauthorized") return { state: "unauthorized", detail: text };
    return { state: "failed", detail: typeof reason === "string" ? `${reason}: ${text}` : text };
  }
  return { state: "failed", detail: error instanceof Error ? error.message : String(error) };
}

// Runs one call and records how it went. The call is started inside, so a synchronous throw, such
// as node access that does not know the unit, is caught too.
export async function attempt<T>(call: () => Promise<T>, timeoutMs: number, what: string): Promise<Result<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NodeError("unreachable", `${what} did not answer within ${timeoutMs} ms`, "timeout")), timeoutMs);
    });
    const value = await Promise.race([Promise.resolve().then(call), timeout]);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, outcome: outcomeOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

function notRunning(unit: UnitSnapshot, network: NetworkSnapshot): ReadOutcome {
  const parked = network.layout === "shared" && unit.kind === "validator" && unit.status === "stopped";
  return { state: "not-running", detail: parked ? "parked" : unit.status };
}

async function readUnit(ctx: ServerContext, unit: UnitSnapshot, network: NetworkSnapshot, options: ReadOptions): Promise<UnitReading> {
  const failed = (outcome: ReadOutcome): UnitReading => ({
    unit: unit.id,
    participantId: null,
    parties: { ok: false, outcome },
    packages: { ok: false, outcome },
  });
  if (NOT_UP.has(unit.status)) return failed(notRunning(unit, network));
  let ledger: LedgerApi;
  try {
    // Node access that does not know the unit, or has no endpoint for it, throws here.
    ledger = ctx.nodes.ledger(unit.id, options.actor);
  } catch (error) {
    return failed(outcomeOf(error));
  }
  const [participantId, parties, packages] = await Promise.all([
    attempt(() => ledger.participantId(), options.callTimeoutMs, `${unit.id}'s participant id`),
    attempt(() => ledger.parties(), options.callTimeoutMs, `${unit.id}'s parties`),
    attempt(() => ledger.packages(), options.callTimeoutMs, `${unit.id}'s packages`),
  ]);
  return { unit: unit.id, participantId: participantId.ok ? participantId.value : null, parties, packages };
}

// Vetting is read from one participant and checked against a second. Units that answered for their
// parties are tried first, the sv unit before validators. Units known to be unreachable or to
// refuse Sandtable's user are not asked again.
function vettingCandidates(units: readonly UnitSnapshot[], readings: readonly UnitReading[]): string[] {
  const byId = new Map(readings.map((reading) => [reading.unit, reading]));
  const rank = (unit: UnitSnapshot): number => {
    const parties = byId.get(unit.id)?.parties;
    if (parties === undefined) return 9;
    if (parties.ok) return unit.kind === "sv" ? 0 : 1;
    return parties.outcome.state === "failed" ? 2 : 9;
  };
  return units
    .map((unit, index) => ({ unit, index, rank: rank(unit) }))
    .filter((entry) => entry.rank < 9)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.unit.id);
}

async function readVetting(
  ctx: ServerContext,
  units: readonly UnitSnapshot[],
  readings: readonly UnitReading[],
  options: ReadOptions,
): Promise<VettingReading[]> {
  const tried: VettingReading[] = [];
  for (const unit of vettingCandidates(units, readings)) {
    if (tried.filter((reading) => reading.result.ok).length >= options.vettingSources) break;
    const result = await attempt(() => ctx.nodes.ledger(unit, options.actor).vetting(), options.callTimeoutMs, `${unit}'s vetting`);
    tried.push({ unit, result });
  }
  return tried;
}

// Aliases come from state, which records the party id each alias resolved to on each unit. The
// spec says which of them it declares. Both are local files; if one cannot be read, the aliases
// are left out or marked unknown, and the reason is logged.
async function readAliases(ctx: ServerContext): Promise<AliasRecord[]> {
  const [state, spec] = await Promise.allSettled([ctx.network.state(), ctx.network.spec()]);
  if (state.status === "rejected") {
    ctx.log(`topology: aliases left out, state could not be read: ${outcomeOf(state.reason).detail ?? ""}`);
    return [];
  }
  if (spec.status === "rejected") ctx.log(`topology: whether aliases are in the spec is unknown: ${outcomeOf(spec.reason).detail ?? ""}`);
  const declared = spec.status === "fulfilled" ? new Set(spec.value.seed.parties.map((party) => `${party.on}/${party.alias}`)) : null;
  const records: AliasRecord[] = [];
  for (const [unit, unitState] of Object.entries(state.value.units)) {
    for (const [alias, party] of Object.entries(unitState.parties)) {
      records.push({ unit, alias, party, inSpec: declared === null ? null : declared.has(`${unit}/${alias}`) });
    }
  }
  return records;
}

export async function readTopology(ctx: ServerContext, options: ReadOptions): Promise<TopologyReading> {
  const network = await ctx.network.snapshot();
  const units = network.units.filter(hasParticipant);
  const [aliases, readings] = await Promise.all([readAliases(ctx), Promise.all(units.map((unit) => readUnit(ctx, unit, network, options)))]);
  const vetting = await readVetting(ctx, units, readings, options);
  return { readAt: new Date(options.now()).toISOString(), network, aliases, units: readings, vetting };
}
