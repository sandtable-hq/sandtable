// The traffic feature's pure logic: explaining a transaction's envelopes from the sequencer's
// summary, the mediator's verdict, and the parties' hosting; naming each member; and the words the
// screen and the CLI use. No Node or browser imports.

import type { MediatorVerdict, MemberTraffic, TrafficParameters, TrafficSummary } from "@sandtable/model";
import { envelopeCost, isUnlimited, sizeOf } from "./formula.ts";
import type { EnvelopeView, MemberInterval, MemberKind, MemberPoint, MemberView, MembersTraffic, TrafficParametersView, TransactionTraffic } from "./types.ts";

// A member id is "<code>::<uid>", such as "PAR::bank-a::1220…" for a participant.
const KINDS: Readonly<Record<string, MemberKind>> = { PAR: "participant", MED: "mediator", SEQ: "sequencer" };

export function memberKind(member: string): MemberKind {
  return KINDS[member.slice(0, 3)] ?? "other";
}

// The member's uid: its id without the "<code>::" in front.
export function memberUid(member: string): string {
  return /^[A-Z]{3}::/.test(member) ? member.slice(5) : member;
}

// `unitOf` maps a uid to its unit, such as a participant's to the validator whose node it is. The
// sequencers and mediators are the SV's, `synchronizerUnit`.
export function membersView(members: readonly MemberTraffic[], unitOf: (uid: string) => string | null, synchronizerUnit: string | null): MemberView[] {
  const order: Readonly<Record<MemberKind, number>> = { participant: 0, mediator: 1, sequencer: 2, other: 3 };
  return (
    members
      .map((traffic) => ({
        member: traffic.member,
        kind: memberKind(traffic.member),
        unit: memberKind(traffic.member) === "mediator" || memberKind(traffic.member) === "sequencer" ? synchronizerUnit : unitOf(memberUid(traffic.member)),
        unlimited: isUnlimited(traffic.extraTrafficPurchased),
        traffic: { ...traffic },
      }))
      // By kind, then by unit, members of no known unit last, then by id.
      .sort(
        (a, b) =>
          order[a.kind] - order[b.kind] ||
          Number(a.unit === null) - Number(b.unit === null) ||
          (a.unit ?? "").localeCompare(b.unit ?? "") ||
          a.member.localeCompare(b.member),
      )
  );
}

// Adds a sample to each member's history, keeping the newest `max` points per member.
export function addSample(history: Map<string, MemberPoint[]>, members: readonly MemberTraffic[], max: number): void {
  for (const member of members) {
    const points = history.get(member.member) ?? [];
    if (points.at(-1)?.at === member.at) continue;
    points.push({
      at: member.at,
      baseTrafficRemainder: member.baseTrafficRemainder,
      extraTrafficPurchased: member.extraTrafficPurchased,
      extraTrafficConsumed: member.extraTrafficConsumed,
    });
    while (points.length > max) points.shift();
    history.set(member.member, points);
  }
}

export function historyOf(history: ReadonlyMap<string, readonly MemberPoint[]>): MembersTraffic["history"] {
  return [...history.entries()]
    .map(([member, points]) => ({ member, points: points.map((point) => ({ ...point })) }))
    .sort((a, b) => a.member.localeCompare(b.member));
}

export interface ExplainInput {
  updateId: string;
  unit: string;
  recordTime: string;
  summary: TrafficSummary;
  // Null when the mediator's verdict could not be read or found: the views are then unknown.
  verdict: MediatorVerdict | null;
  // The participant uids that host a party. Null when its hosting could not be read.
  hostsOf(party: string): readonly string[] | null;
  unitOf(uid: string): string | null;
  parameters: TrafficParametersView;
  // What could not be read before this, such as the verdict, with why.
  unknowns: string[];
}

export function explainTransaction(input: ExplainInput): TransactionTraffic {
  const traffic: TrafficParameters | null = input.parameters.parameters;
  // A participant's admin party has the participant's uid as its id, and no party-to-participant
  // mapping: its participant hosts it. The mediator names the submitting participant's among a view's
  // informees (the traffic suite's first run, spike F34).
  const hostsOf = (party: string): readonly string[] | null => input.hostsOf(party) ?? (input.unitOf(party) !== null ? [party] : null);
  const views = input.verdict?.views ?? [];
  const unknowns = [...input.unknowns];
  const unknownHosting = new Set<string>();
  const envelopes = input.summary.envelopes.map((envelope, index): EnvelopeView => {
    const onIt = views.filter((view) => envelope.viewHashes.includes(view.hash));
    const unknownViewHashes = envelope.viewHashes.filter((hash) => !onIt.some((view) => view.hash === hash));
    const base: EnvelopeView = {
      index,
      cost: envelope.cost,
      views: onIt.map((view) => ({ id: view.id, informees: [...view.informees] })),
      unknownViewHashes,
      recipients: null,
      size: null,
      writeCost: null,
      readCost: null,
    };
    if (onIt.length === 0) return base;
    const participants = new Set<string>();
    let known = true;
    for (const informee of onIt.flatMap((view) => view.informees)) {
      const hosts = hostsOf(informee);
      if (hosts === null) {
        known = false;
        unknownHosting.add(informee);
        continue;
      }
      for (const host of hosts) participants.add(host);
    }
    if (!known) return base;
    const sorted = [...participants].sort();
    const recipients = { participants: sorted, units: sorted.map((uid) => input.unitOf(uid)) };
    const size = traffic === null ? null : sizeOf(envelope.cost, sorted.length, traffic.readVsWriteScalingFactor);
    if (size === null || traffic === null) return { ...base, recipients };
    const split = envelopeCost(size, sorted.length, traffic.readVsWriteScalingFactor);
    return { ...base, recipients, size, writeCost: split.writeCost, readCost: split.readCost };
  });
  for (const party of unknownHosting) unknowns.push(`The hosting of ${party} could not be read, so the participants its views went to are unknown.`);
  const sum = envelopes.reduce((total, envelope) => total + envelope.cost, 0) + (traffic?.baseEventCost ?? 0);
  const onEnvelopes = input.summary.envelopes.flatMap((envelope) => envelope.viewHashes);
  const withRecipients = envelopes.filter((envelope) => envelope.recipients !== null);
  return {
    updateId: input.updateId,
    unit: input.unit,
    recordTime: input.recordTime,
    submittingParticipant:
      input.verdict === null ? null : { participant: input.verdict.submittingParticipant, unit: input.unitOf(input.verdict.submittingParticipant) },
    submittingParties: input.verdict?.submittingParties ?? [],
    totalCost: input.summary.totalCost,
    envelopes,
    parameters: input.parameters,
    checks: {
      addsUp: sum === input.summary.totalCost,
      everyViewOnce: input.verdict === null ? null : views.every((view) => onEnvelopes.filter((hash) => hash === view.hash).length === 1),
      sizesFit: withRecipients.length === 0 || traffic === null ? null : withRecipients.every((envelope) => envelope.size !== null),
    },
    unknowns,
    mainnet: null,
  };
}

// A time `micros` microseconds earlier, to the microsecond: RFC 3339 in UTC with six digits.
export function timeBefore(iso: string, micros: number): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (match === null) throw new RangeError(`not an RFC 3339 time in UTC: ${iso}`);
  const total = new Date(`${match[1]}Z`).getTime() * 1000 + Number((match[2] ?? "").padEnd(6, "0").slice(0, 6)) - micros;
  const millis = Math.floor(total / 1000);
  const rest = total - millis * 1000;
  return `${new Date(millis).toISOString().slice(0, 23)}${String(rest).padStart(3, "0")}Z`;
}

// Microseconds since the epoch of an RFC 3339 UTC time with up to nanoseconds.
export function microsOf(iso: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (match === null) throw new RangeError(`not an RFC 3339 time in UTC: ${iso}`);
  return new Date(`${match[1]}Z`).getTime() * 1000 + Number((match[2] ?? "").padEnd(6, "0").slice(0, 6));
}

// The free allowance that refills between two times: the rate times the time, rounded down. Canton
// rounds down at each message instead, so the true refill is at most this, and less by under one
// byte per message.
export function refillBetween(parameters: TrafficParameters, from: string, to: string): number {
  const micros = microsOf(to) - microsOf(from);
  if (micros <= 0) return 0;
  return Math.floor((parameters.maxBaseTrafficAmount * micros) / (parameters.baseAccumulationSeconds * 1_000_000));
}

// The confirmation requests each participant submitted, by uid: how many, and what they cost. A
// verdict whose time has no summary is not counted, and `missing` says how many.
export function transactionsBySubmitter(
  verdicts: readonly MediatorVerdict[],
  summaries: readonly TrafficSummary[],
): { byParticipant: Map<string, { count: number; bytes: number }>; missing: number } {
  const cost = new Map(summaries.map((summary) => [summary.sequencingTime, summary.totalCost]));
  const byParticipant = new Map<string, { count: number; bytes: number }>();
  let missing = 0;
  for (const verdict of verdicts) {
    const bytes = cost.get(verdict.recordTime);
    if (bytes === undefined) {
      missing += 1;
      continue;
    }
    const uid = memberUid(verdict.submittingParticipant);
    const entry = byParticipant.get(uid) ?? { count: 0, bytes: 0 };
    byParticipant.set(uid, { count: entry.count + 1, bytes: entry.bytes + bytes });
  }
  return { byParticipant, missing };
}

// One member between two samples. Spending is known when the allowance cannot have been full: the
// earlier reading plus the refill since is at most the cap, so the cap never bound. It is then the
// allowance used, refill counted, plus bought traffic used.
export function intervalOf(
  previous: MemberPoint,
  current: MemberPoint,
  parameters: TrafficParameters,
  transactions: { count: number; bytes: number },
  incomplete: string | null,
): MemberInterval {
  const refill = refillBetween(parameters, previous.at, current.at);
  const known = previous.baseTrafficRemainder + refill <= parameters.maxBaseTrafficAmount;
  const spent = known
    ? previous.baseTrafficRemainder + refill - current.baseTrafficRemainder + (current.extraTrafficConsumed - previous.extraTrafficConsumed)
    : null;
  return {
    from: previous.at,
    to: current.at,
    spent,
    transactions: transactions.count,
    transactionBytes: transactions.bytes,
    unattributed: spent === null || incomplete !== null ? null : spent - transactions.bytes,
    incomplete,
  };
}

// Adds an interval to a member's list, keeping the newest `max`.
export function addInterval(intervals: Map<string, MemberInterval[]>, member: string, interval: MemberInterval, max: number): void {
  const list = intervals.get(member) ?? [];
  list.push(interval);
  while (list.length > max) list.shift();
  intervals.set(member, list);
}

export interface UnattributedSummary {
  // Seconds covered by intervals whose unattributed part is known, and by all intervals.
  knownSeconds: number;
  totalSeconds: number;
  spent: number;
  transactionBytes: number;
  unattributed: number;
  // Unattributed bytes per minute over the known seconds. Null with none known.
  perMinute: number | null;
}

// Over a member's intervals: the unattributed part where it is known, and how much time that covers.
export function summarizeIntervals(intervals: readonly MemberInterval[]): UnattributedSummary {
  let knownSeconds = 0;
  let totalSeconds = 0;
  let spent = 0;
  let transactionBytes = 0;
  let unattributed = 0;
  for (const interval of intervals) {
    const seconds = (microsOf(interval.to) - microsOf(interval.from)) / 1_000_000;
    totalSeconds += seconds;
    if (interval.unattributed === null || interval.spent === null) continue;
    knownSeconds += seconds;
    spent += interval.spent;
    transactionBytes += interval.transactionBytes;
    unattributed += interval.unattributed;
  }
  return { knownSeconds, totalSeconds, spent, transactionBytes, unattributed, perMinute: knownSeconds === 0 ? null : (unattributed * 60) / knownSeconds };
}

export function intervalsOf(intervals: ReadonlyMap<string, readonly MemberInterval[]>): MembersTraffic["intervals"] {
  return [...intervals.entries()]
    .map(([member, list]) => ({ member, intervals: list.map((interval) => ({ ...interval })) }))
    .sort((a, b) => a.member.localeCompare(b.member));
}

// ---------------------------------------------------------------------------------------------
// Words

// "2,973 bytes", "400,000 bytes".
export function bytes(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "byte" : "bytes"}`;
}

// The free allowance in words: "400,000 bytes per 20 minutes".
export function describeAllowance(parameters: TrafficParameters): string {
  const seconds = parameters.baseAccumulationSeconds;
  const window = seconds % 60 === 0 ? `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}` : `${seconds} s`;
  return `${bytes(parameters.maxBaseTrafficAmount)} per ${window}`;
}

// What an envelope is, in a few words.
export function envelopeLabel(envelope: EnvelopeView): string {
  if (envelope.views.length === 0) return envelope.unknownViewHashes.length > 0 ? "Views the mediator did not name" : "Without a view";
  return envelope.views.length === 1 ? `View ${envelope.views[0]?.id ?? ""}` : `Views ${envelope.views.map((view) => view.id).join(", ")}`;
}

// The address of a transaction's traffic, below the module's base.
export function transactionPath(updateId: string, unit: string | null): string {
  const search = unit === null ? "" : `?${new URLSearchParams({ unit }).toString()}`;
  return `/transactions/${encodeURIComponent(updateId)}${search}`;
}

// The update id and unit in a path below the module's base, or null when the path names none.
export function parseTransactionPath(rest: string, search: string): { updateId: string; unit: string | null } | null {
  const match = /^\/transactions\/([^/]+)\/?$/.exec(rest);
  if (match === null) return null;
  const unit = new URLSearchParams(search).get("unit")?.trim();
  return { updateId: decodeURIComponent(match[1] as string), unit: unit === undefined || unit === "" ? null : unit };
}

export const trafficKeys = {
  parameters: "traffic/parameters",
  members: "traffic/members",
  prices: "traffic/prices",
  transaction: (updateId: string, unit: string | null): string => `traffic/transaction/${unit ?? "*"}/${updateId}`,
} as const;
