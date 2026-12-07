// The traffic feature's server module (PLAN.md section 17, milestone M5, phases T1 and T2): the
// synchronizer's traffic parameters, each transaction's envelopes as the SV's sequencer charged them
// with the views the SV's mediator saw, and every member's traffic now and over time. Read-only: it
// changes nothing on any node. The one thing it writes is a person's refresh of MainNet's prices, into
// Sandtable's home.
//
// Every read is made on the sv unit's sequencer and mediator Admin API, and, for a party's hosting,
// on its participant's. A transaction's update is found through the Ledger API as Sandtable's reader.

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readDsoTraffic, readScanTraffic } from "@sandtable/canton-client";
import { homePaths, sandtableHome } from "@sandtable/home";
import { install } from "@sandtable/install";
import {
  handler,
  RouteError,
  TrafficSnapshotSchema,
  type MediatorVerdict,
  type MemberTraffic,
  type ServerContext,
  type ServerModule,
  type ServiceDef,
  type TrafficSnapshot,
  type TrafficSummary,
} from "@sandtable/model";
import {
  addInterval,
  addSample,
  ageInDays,
  explainTransaction,
  isStale,
  priceBytes,
  historyOf,
  intervalOf,
  intervalsOf,
  isDsoPage,
  MAX_SAMPLES,
  memberKind,
  membersView,
  memberUid,
  microsOf,
  SAMPLE_EVERY_MS,
  snapshotFrom,
  TRAFFIC_TOPICS,
  trafficRoutes,
  transactionsBySubmitter,
  TransactionRequestSchema,
  type MemberInterval,
  type MemberPoint,
  type PricesView,
  type ScanPublished,
  type TrafficParametersView,
} from "../shared/index.ts";
import { adminOf, describe, findUpdate, hostingReader, readMembers, readParameters, readVerdict, svOf, unitsByParticipant } from "./read.ts";

// The most verdicts one interval reads. More, and the interval says its transactions are not all
// counted.
export const VERDICTS_PER_INTERVAL = 1000;

export interface TrafficModuleOptions {
  sampleEveryMs?: number;
  maxSamples?: number;
  verdictsPerInterval?: number;
  // How long the parameters answer requests before they are read again. They change rarely.
  parametersTtlMs?: number;
  // Where the public networks' snapshots are: stacks/networks/ of the install.
  snapshotsDir?: string;
  // Where a person's refreshed snapshots are: networks/ in Sandtable's home (packages/home).
  homeSnapshotsDir?: string;
  // Reads what a public network's Scan publishes from a snapshot's source URL. Tests give their own.
  readSource?: (url: string, now: Date, signal: AbortSignal) => Promise<ScanPublished>;
  now?: () => Date;
}

// The two places a public network's snapshot can be: the one that comes with Sandtable, and a
// person's refresh of it.
export interface SnapshotDirs {
  bundled: string;
  home: string;
}

// A page that republishes a Scan's DSO info is read as written; a Scan, at its /api/scan/v1/dso.
async function readSource(url: string, now: Date, signal: AbortSignal): Promise<ScanPublished> {
  return isDsoPage(url) ? readDsoTraffic({ dsoUrl: url, now, signal }) : readScanTraffic({ scanUrl: url, now, signal });
}

type SnapshotRead = { snapshot: TrafficSnapshot } | { missing: true } | { problem: string };

async function readSnapshot(file: string): Promise<SnapshotRead> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
    return { problem: `${file} could not be read: ${describe(error)}` };
  }
  try {
    return { snapshot: TrafficSnapshotSchema.parse(JSON.parse(text)) };
  } catch (error) {
    return { problem: `${file} is not a snapshot Sandtable can read: ${describe(error)}` };
  }
}

// A public network's dated snapshot, read from its files each time: they are small, and a refresh shows
// at once. The newer of the one that comes with Sandtable and the person's refresh is used, so a newer
// version of Sandtable brings newer prices without the person's old refresh hiding them. A snapshot that
// cannot be read is unknown with the reason, never zero prices.
export async function readPrices(dirs: SnapshotDirs, network: string, now: Date): Promise<PricesView> {
  const [bundled, home] = await Promise.all([readSnapshot(join(dirs.bundled, `${network}.json`)), readSnapshot(join(dirs.home, `${network}.json`))]);
  const candidates = [
    ...("snapshot" in bundled ? [{ snapshot: bundled.snapshot, origin: "bundled" as const }] : []),
    ...("snapshot" in home ? [{ snapshot: home.snapshot, origin: "refreshed" as const }] : []),
  ].sort((a, b) => Date.parse(b.snapshot.readAt) - Date.parse(a.snapshot.readAt));
  const chosen = candidates[0];
  // A refresh that cannot be read is said, even when the prices that come with Sandtable stand in for it.
  const note = "problem" in home ? `Your refreshed prices are not used: ${home.problem}` : null;
  if (chosen !== undefined)
    return {
      network,
      snapshot: chosen.snapshot,
      origin: chosen.origin,
      ageDays: ageInDays(chosen.snapshot, now),
      stale: isStale(chosen.snapshot, now),
      unknown: null,
      note,
    };
  const unknown =
    "problem" in bundled
      ? `The prices that come with Sandtable cannot be used: ${bundled.problem}`
      : `This Sandtable has no snapshot of ${network}'s prices: ${join(dirs.bundled, `${network}.json`)} is missing. Install Sandtable again, or in a checkout of its repository run npm run traffic:snapshot.`;
  return { network, snapshot: null, origin: null, ageDays: null, stale: false, unknown, note };
}

// Writes a file in one rename, so a crash never leaves half a snapshot behind.
async function writeAtomic(file: string, text: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o644, flag: "wx" });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export function createTrafficModule(options: TrafficModuleOptions = {}): ServerModule & { sample(ctx: ServerContext): Promise<boolean> } {
  const now = options.now ?? (() => new Date());
  const sampleEveryMs = options.sampleEveryMs ?? SAMPLE_EVERY_MS;
  const maxSamples = options.maxSamples ?? MAX_SAMPLES;
  const parametersTtlMs = options.parametersTtlMs ?? 30_000;
  const verdictsPerInterval = options.verdictsPerInterval ?? VERDICTS_PER_INTERVAL;
  const snapshotDirs: SnapshotDirs = {
    bundled: options.snapshotsDir ?? join(install.stacks, "networks"),
    home: options.homeSnapshotsDir ?? homePaths(sandtableHome(process.env)).networks,
  };
  const readPublished = options.readSource ?? readSource;
  const history = new Map<string, MemberPoint[]>();
  const intervals = new Map<string, MemberInterval[]>();
  // The last two samples. An interval is worked out one sample late, so every transaction in it has
  // had a whole sampling period for the mediator's verdict before the verdicts are read.
  let samples: { at: string; points: Map<string, MemberPoint> }[] = [];
  let cached: { at: number; sv: string; value: TrafficParametersView } | null = null;

  const svOrError = async (ctx: ServerContext) => {
    const snapshot = await ctx.network.snapshot();
    const sv = svOf(snapshot);
    if (sv === null) throw new RouteError("not-found", "The network has no sv unit, whose sequencer reports traffic.");
    return { snapshot, sv: sv.id };
  };

  const parameters = async (ctx: ServerContext, sv: string): Promise<TrafficParametersView> => {
    if (cached !== null && cached.sv === sv && now().getTime() - cached.at < parametersTtlMs && cached.value.unknown === null) return cached.value;
    const value = await readParameters(ctx, sv, now);
    cached = { at: now().getTime(), sv, value };
    return value;
  };

  // Every participant between the two samples before this one: what it spent, and its transactions,
  // from the mediator's verdicts in the interval and the sequencer's charge for each.
  const interval = async (ctx: ServerContext, sv: string, from: (typeof samples)[number], to: (typeof samples)[number]): Promise<void> => {
    const traffic = (await parameters(ctx, sv)).parameters;
    if (traffic === null) return;
    let incomplete: string | null = null;
    let verdicts: MediatorVerdict[];
    let summaries: TrafficSummary[] = [];
    try {
      const read = await adminOf(ctx, sv).mediator.verdicts({ after: from.at, limit: verdictsPerInterval });
      if (read.length >= verdictsPerInterval) incomplete = `more than ${verdictsPerInterval} transactions from ${from.at}: only that many were read`;
      const start = microsOf(from.at);
      const end = microsOf(to.at);
      verdicts = read.filter((verdict) => microsOf(verdict.recordTime) > start && microsOf(verdict.recordTime) <= end);
      summaries = verdicts.length === 0 ? [] : await adminOf(ctx, sv).sequencer.trafficSummaries(verdicts.map((verdict) => verdict.recordTime));
    } catch (error) {
      incomplete = `the interval's transactions could not be read: ${describe(error)}`;
      verdicts = [];
    }
    const { byParticipant, missing } = transactionsBySubmitter(verdicts, summaries);
    if (missing > 0 && incomplete === null) incomplete = `${missing} of the interval's transactions have no summary from the sequencer`;
    for (const [member, point] of to.points) {
      if (memberKind(member) !== "participant") continue;
      const previous = from.points.get(member);
      if (previous === undefined) continue;
      const transactions = byParticipant.get(memberUid(member)) ?? { count: 0, bytes: 0 };
      addInterval(intervals, member, intervalOf(previous, point, traffic, transactions, incomplete), maxSamples);
    }
  };

  // One sample of every member's traffic, kept in the history, and the interval before the last one
  // worked out. False when the network has no running sv unit or the sequencer could not be read:
  // the history keeps what it had.
  const sample = async (ctx: ServerContext): Promise<boolean> => {
    try {
      const snapshot = await ctx.network.snapshot();
      const sv = svOf(snapshot);
      if (sv === null || sv.status !== "running") return false;
      const members = await readMembers(ctx, sv.id);
      const at = members[0]?.at;
      if (at === undefined) return false;
      if (samples.at(-1)?.at !== at) {
        addSample(history, members, maxSamples);
        samples = [...samples, { at, points: new Map(members.map((member) => [member.member, pointOf(member)])) }].slice(-3);
        const [from, to] = samples.length === 3 ? samples : [];
        if (from !== undefined && to !== undefined) await interval(ctx, sv.id, from, to);
      }
      ctx.events.publish(TRAFFIC_TOPICS.members, null);
      return true;
    } catch {
      return false;
    }
  };

  const sampler: ServiceDef = {
    name: "traffic-sampler",
    async start(ctx, signal) {
      const timer = setInterval(() => void sample(ctx), sampleEveryMs);
      timer.unref();
      signal.addEventListener("abort", () => clearInterval(timer), { once: true });
      void sample(ctx);
    },
  };

  const parametersRoute = handler(trafficRoutes.parameters, undefined, async (_request, ctx) => {
    const { sv } = await svOrError(ctx);
    return parameters(ctx, sv);
  });

  const transactionRoute = handler(trafficRoutes.transaction, TransactionRequestSchema, async ({ params, body }, ctx) => {
    const { snapshot, sv } = await svOrError(ctx);
    const found = await findUpdate(ctx, snapshot, params.updateId, body.unit);
    let summary;
    try {
      [summary] = await adminOf(ctx, sv).sequencer.trafficSummaries([found.recordTime]);
    } catch (error) {
      throw new RouteError("node-unreachable", `${sv}'s sequencer did not give the traffic of the event at ${found.recordTime}: ${describe(error)}`, {
        updateId: params.updateId,
      });
    }
    if (summary === undefined) throw new RouteError("not-found", `${sv}'s sequencer has no event at ${found.recordTime}.`, { updateId: params.updateId });
    const unknowns: string[] = [];
    let verdict = null;
    try {
      verdict = await readVerdict(ctx, sv, params.updateId, found.recordTime);
      if (verdict === null) unknowns.push(`${sv}'s mediator gave no verdict for this update from its record time, so its views are unknown.`);
    } catch (error) {
      unknowns.push(`${sv}'s mediator could not be asked for its verdict, so the views are unknown: ${describe(error)}`);
    }
    const hosting = hostingReader(ctx, sv);
    const hosts = new Map<string, readonly string[] | null>();
    for (const party of new Set((verdict?.views ?? []).flatMap((view) => view.informees))) hosts.set(party, await hosting(party));
    const explained = explainTransaction({
      updateId: params.updateId,
      unit: found.unit,
      recordTime: found.recordTime,
      summary,
      verdict,
      hostsOf: (party) => hosts.get(party) ?? null,
      unitOf: unitsByParticipant(snapshot),
      parameters: await parameters(ctx, sv),
      unknowns,
    });
    // The charge at MainNet's fees and prices: priced, not projected (phase T3 projects).
    const mainnet = await readPrices(snapshotDirs, "mainnet", now());
    return mainnet.snapshot === null
      ? explained
      : { ...explained, mainnet: { readAt: mainnet.snapshot.readAt, stale: mainnet.stale, priced: priceBytes(explained.totalCost, mainnet.snapshot) } };
  });

  const membersRoute = handler(trafficRoutes.members, undefined, async (_request, ctx) => {
    const { snapshot, sv } = await svOrError(ctx);
    const readAt = now().toISOString();
    let members: MemberTraffic[] = [];
    let unknown: string | null = null;
    try {
      members = await readMembers(ctx, sv);
    } catch (error) {
      unknown = `${sv}'s sequencer could not be asked: ${describe(error)}`;
    }
    return {
      members: membersView(members, unitsByParticipant(snapshot), sv),
      history: historyOf(history),
      intervals: intervalsOf(intervals),
      sampleEveryMs,
      readAt,
      unknown,
    };
  });

  const pricesRoute = handler(trafficRoutes.prices, undefined, async () => readPrices(snapshotDirs, "mainnet", now()));

  // MainNet's fees and prices read again, from the address the snapshot in use was read from, and
  // kept in Sandtable's home. A failed read writes nothing, so the prices stay as they were.
  const refreshRoute = handler(trafficRoutes.refreshPrices, undefined, async ({ signal }) => {
    const current = await readPrices(snapshotDirs, "mainnet", now());
    const base = current.snapshot;
    if (base === null) throw new RouteError("not-found", `Sandtable has no address to read MainNet's prices from. ${current.unknown ?? ""}`.trim());
    if (base.source.kind !== "scan")
      throw new RouteError("not-found", `MainNet's prices were entered by hand (${base.source.from}), so Sandtable has no address to read them from again.`);
    const url = base.source.url;
    const at = now();
    let read: ScanPublished;
    try {
      read = await readPublished(url, at, signal);
    } catch (error) {
      throw new RouteError("node-unreachable", `MainNet's prices could not be read from ${url}, so they are as they were: ${describe(error)}`, { url });
    }
    const next = snapshotFrom(read, { network: "mainnet", url, readAt: at.toISOString(), previous: base });
    await mkdir(snapshotDirs.home, { recursive: true });
    await writeAtomic(join(snapshotDirs.home, "mainnet.json"), `${JSON.stringify(next, null, 2)}\n`);
    return readPrices(snapshotDirs, "mainnet", now());
  });

  return { name: "traffic", routes: [parametersRoute, transactionRoute, membersRoute, pricesRoute, refreshRoute], services: [sampler], sample };
}

const pointOf = (member: MemberTraffic): MemberPoint => ({
  at: member.at,
  baseTrafficRemainder: member.baseTrafficRemainder,
  extraTrafficPurchased: member.extraTrafficPurchased,
  extraTrafficConsumed: member.extraTrafficConsumed,
});

const traffic: ServerModule = createTrafficModule();

export default traffic;
