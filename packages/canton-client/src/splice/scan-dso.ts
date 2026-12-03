// A Splice network's traffic fees and prices, from one of its Scans (PLAN.md section 17, milestone
// M5, phase T2): GET <scan>/api/scan/v1/dso, getDsoInfoV1 in Scan's OpenAPI at the stack's Splice
// tag, answering GetDsoInfoResponseV1, or the same response from a full URL that republishes it. The
// maintainer command that refreshes stacks/networks/ calls it with a URL the maintainer names; nothing
// in the daemon does.
//
// - The fees are AmuletRules' `configSchedule`: an initial value and future values in ascending time.
//   Scan's own description says not to assume the initial value is current, so the one in effect is
//   the latest future value whose time has passed, else the initial value.
// - The price comes from the latest open mining round: the coin price, and the traffic price when the
//   round sets one (Splice's Round.daml, OpenMiningRound).
// - Contract payloads are Daml's JSON: integers and decimals as text, a RelTime as `microseconds`, a
//   tuple as `_1` and `_2`, a map as a list of pairs. Numbers written as JSON numbers are read too.
//
// The tests use a response built from the OpenAPI and the Daml types. MainNet's DSO info, as the
// Global Synchronizer Foundation's public page republishes it, decoded at 2026-12-02T23:11Z
// (stacks/networks/mainnet.json).

import type { TrafficFees, TrafficRound } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import type { FetchFn } from "../transport.ts";
import { list, object, parseBody, string, type WireObject } from "../wire.ts";
import { spliceCall, type SpliceContext } from "./context.ts";

export interface ScanTraffic {
  dsoParty: string;
  fees: TrafficFees;
  round: TrafficRound;
  svs: number;
}

// A Scan's base URL as a maintainer may write it, with or without /api/scan, to its API's base.
export function scanApiBase(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/api/scan") ? trimmed : `${trimmed}/api/scan`;
}

function whole(value: unknown, what: string, where: string): number {
  const number = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number)) throw protocolError(where, `expected ${what} to be a whole number`);
  return number;
}

function decimalText(value: unknown, what: string, where: string): string {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== "string" || !/^\d+(\.\d+)?$/.test(text)) throw protocolError(where, `expected ${what} to be a decimal`);
  // Daml writes trailing zeros, such as "16.6700000000": the value is the same without them.
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function payloadOf(contractWithState: unknown, what: string, where: string): WireObject {
  return object(object(object(contractWithState, `${where}: ${what}`).contract, `${where}: ${what}.contract`).payload, `${where}: ${what}.contract.payload`);
}

function feesOf(config: unknown, effectiveFrom: string | null, where: string): TrafficFees {
  const fees = object(object(object(config, where).decentralizedSynchronizer, `${where}: decentralizedSynchronizer`).fees, `${where}: fees`);
  const limits = object(fees.baseRateTrafficLimits, `${where}: baseRateTrafficLimits`);
  const window = object(limits.burstWindow, `${where}: burstWindow`);
  return {
    burstAmount: whole(limits.burstAmount, "burstAmount", where),
    burstWindowSeconds: whole(window.microseconds, "burstWindow.microseconds", where) / 1_000_000,
    extraTrafficPrice: decimalText(fees.extraTrafficPrice, "extraTrafficPrice", where),
    readVsWriteScalingFactor: whole(fees.readVsWriteScalingFactor, "readVsWriteScalingFactor", where),
    minTopupAmount: whole(fees.minTopupAmount, "minTopupAmount", where),
    effectiveFrom,
  };
}

// A future value is a tuple: { _1: time, _2: config }, or [time, config].
function futureValueOf(entry: unknown, where: string): { at: string; config: unknown } {
  if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string") return { at: entry[0], config: entry[1] };
  const tuple = object(entry, where);
  return { at: string(tuple, "_1", where), config: tuple._2 };
}

export function feesInEffect(schedule: WireObject, now: Date, where: string): TrafficFees {
  const future = (schedule.futureValues === undefined || schedule.futureValues === null ? [] : list(schedule, "futureValues", where)).map((entry) =>
    futureValueOf(entry, `${where}: futureValues`),
  );
  const passed = future.filter((entry) => {
    const at = Date.parse(entry.at);
    if (Number.isNaN(at)) throw protocolError(where, `a future value's time is not a time: ${entry.at}`);
    return at <= now.getTime();
  });
  const latest = passed.at(-1);
  return latest === undefined ? feesOf(schedule.initialValue, null, `${where}: initialValue`) : feesOf(latest.config, latest.at, `${where}: futureValues`);
}

function roundOf(payload: WireObject, where: string): TrafficRound {
  const trafficPrice = payload.trafficPrice;
  return {
    number: whole(object(payload.round, `${where}: round`).number, "round.number", where),
    amuletPrice: decimalText(payload.amuletPrice, "amuletPrice", where),
    trafficPrice: trafficPrice === undefined || trafficPrice === null ? null : decimalText(trafficPrice, "trafficPrice", where),
    opensAt: string(payload, "opensAt", where),
  };
}

// The DSO rules' `svs` map, as a list of pairs or an object.
function countSvs(payload: WireObject, where: string): number {
  const svs = payload.svs;
  const count = Array.isArray(svs) ? svs.length : Object.keys(object(svs, `${where}: svs`)).length;
  if (count === 0) throw protocolError(where, "the DSO rules list no SV");
  return count;
}

export function decodeDsoTraffic(body: unknown, now: Date, where: string): ScanTraffic {
  const info = object(body, where);
  const amuletRules = payloadOf(info.amulet_rules, "amulet_rules", where);
  return {
    dsoParty: string(info, "dso_party_id", where),
    fees: feesInEffect(object(amuletRules.configSchedule, `${where}: configSchedule`), now, `${where}: amulet_rules`),
    round: roundOf(payloadOf(info.latest_mining_round, "latest_mining_round", where), `${where}: latest_mining_round`),
    svs: countSvs(payloadOf(info.dso_rules, "dso_rules", where), `${where}: dso_rules`),
  };
}

interface ReadOptions {
  now: Date;
  fetch?: FetchFn;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function readAt(base: string, path: string, input: ReadOptions): Promise<ScanTraffic> {
  const ctx: SpliceContext = {
    transport: { fetch: input.fetch ?? globalThis.fetch, timeoutMs: input.timeoutMs ?? 30_000, signal: input.signal },
    base: () => base,
  };
  return spliceCall(ctx, { method: "GET", path }, { decode: (response) => decodeDsoTraffic(parseBody(response), input.now, response.what) });
}

export function readScanTraffic(input: ReadOptions & { scanUrl: string }): Promise<ScanTraffic> {
  return readAt(scanApiBase(input.scanUrl), "/v1/dso", input);
}

// A full URL that answers the same GetDsoInfoResponseV1 as a Scan's /v1/dso, such as a page that
// republishes it, for a network whose Scans only answer allowlisted addresses. The URL is read as it
// is written, without a query.
export function readDsoTraffic(input: ReadOptions & { dsoUrl: string }): Promise<ScanTraffic> {
  const url = new URL(input.dsoUrl.trim());
  const path = url.pathname.replace(/\/+$/, "");
  const cut = path.lastIndexOf("/");
  return readAt(`${url.origin}${path.slice(0, cut)}`, cut < 0 ? "/" : path.slice(cut), input);
}
