// The traffic screen (PLAN.md section 17, milestone M5, phases T1 and T2): at /traffic, the
// synchronizer's traffic parameters, MainNet's dated prices, and every member's traffic, with the
// daemon's samples over time; at /traffic/transactions/<updateId>?unit=<unit>, what one transaction
// cost, envelope by envelope, and that charge at MainNet's prices. Everything local is read from the
// SV's sequencer and mediator; what could not be read says why.

import { useEffect, useState, type FormEvent } from "react";
import type { QueryResult, ScreenProps, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Id,
  KeyValue,
  Meter,
  PageHeader,
  Skeleton,
  Table,
  Tabs,
  TextField,
  useToast,
  type Column,
  type TabItem,
} from "@sandtable/ui";
import {
  bytes,
  coin,
  describeAllowance,
  envelopeLabel,
  priceBytes,
  pricePerMb,
  STALE_AFTER_DAYS,
  usd,
  parseTransactionPath,
  summarizeIntervals,
  TRAFFIC_TOPICS,
  trafficKeys,
  trafficRoutes,
  transactionPath,
  type EnvelopeView,
  type MemberInterval,
  type MemberPoint,
  type MemberView,
  type MembersTraffic,
  type PricesView,
  type TrafficParametersView,
  type TransactionTraffic,
} from "../shared/index.ts";
import styles from "./Traffic.module.css";

type View = "members" | "transaction";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const formatTime = (iso: string | null): string => {
  if (iso === null) return "an unknown time";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString();
};

export function TrafficScreen({ ctx, route }: ScreenProps) {
  const transaction = parseTransactionPath(route.rest, route.search);
  const view: View = transaction !== null || route.rest.startsWith("/transactions") ? "transaction" : "members";
  const tabs: TabItem<View>[] = [
    { id: "members", label: "Members", href: route.base },
    { id: "transaction", label: "A transaction", href: `${route.base}/transactions` },
  ];
  return (
    <div className={styles.screen}>
      <PageHeader
        title="Traffic"
        description="What the synchronizer charges, as the SV's sequencer counts it. The numbers are exact for this network."
        meta={
          <KeyValue
            layout="inline"
            items={[
              { label: "Read from", value: "the Admin API of the SV's sequencer and mediator" },
              { label: "Changes", value: "none" },
            ]}
          />
        }
        tabs={
          <Tabs<View>
            label="Traffic views"
            items={tabs}
            current={view}
            onSelect={(id) => ctx.navigate(id === "members" ? route.base : `${route.base}/transactions`)}
          />
        }
      />
      {view === "members" ? (
        <MembersView ctx={ctx} />
      ) : transaction === null ? (
        <Lookup onOpen={(updateId, unit) => ctx.navigate(`${route.base}${transactionPath(updateId, unit)}`)} />
      ) : (
        <TransactionView key={`${transaction.unit ?? "*"}/${transaction.updateId}`} ctx={ctx} updateId={transaction.updateId} unit={transaction.unit} />
      )}
    </div>
  );
}

function Failed({ query, what }: { query: QueryResult<unknown>; what: string }) {
  return (
    <Callout
      tone="unknown"
      title={`${what} could not be read`}
      actions={
        <Button size="sm" icon="refresh" onClick={query.refetch}>
          Read again
        </Button>
      }
    >
      <p className={styles.muted}>{errorMessage(query.error)}</p>
    </Callout>
  );
}

// ---------------------------------------------------------------------------------------------
// Members

function MembersView({ ctx }: { ctx: WebContext }) {
  const parameters = ctx.useQuery(trafficKeys.parameters, (signal) => ctx.api.call(trafficRoutes.parameters, { signal }));
  const members = ctx.useQuery(trafficKeys.members, (signal) => ctx.api.call(trafficRoutes.members, { signal }));
  const prices = ctx.useQuery(trafficKeys.prices, (signal) => ctx.api.call(trafficRoutes.prices, { signal }));
  const { events } = ctx;
  const refetch = members.refetch;
  // The daemon took a sample: read the members again.
  useEffect(() => events.subscribe(TRAFFIC_TOPICS.members, () => refetch()), [events, refetch]);
  return (
    <div className={styles.stack}>
      {parameters.data === undefined ? (
        parameters.status === "error" ? (
          <Failed query={parameters} what="The traffic parameters" />
        ) : (
          <Skeleton lines={3} />
        )
      ) : (
        <ParametersCard view={parameters.data} />
      )}
      {prices.data === undefined ? (
        prices.status === "error" ? (
          <Failed query={prices} what="MainNet's prices" />
        ) : (
          <Skeleton lines={3} />
        )
      ) : (
        <PricesCard ctx={ctx} view={prices.data} />
      )}
      {members.data === undefined ? (
        members.status === "error" ? (
          <Failed query={members} what="The members' traffic" />
        ) : (
          <Skeleton lines={5} />
        )
      ) : (
        <MembersCard
          answer={members.data}
          max={parameters.data?.parameters?.maxBaseTrafficAmount ?? null}
          busy={members.fetching}
          onRefresh={members.refetch}
        />
      )}
    </div>
  );
}

function ParametersCard({ view }: { view: TrafficParametersView }) {
  const traffic = view.parameters;
  return (
    <Card title="Parameters" description="Read from the synchronizer's topology. A local network uses Splice's defaults.">
      {view.unknown !== null ? (
        <Callout tone="unknown" title="Not known">
          <p className={styles.muted}>{view.unknown}</p>
        </Callout>
      ) : traffic === null ? (
        <p className={styles.muted}>The synchronizer has no traffic control, so it charges nothing.</p>
      ) : (
        <KeyValue
          items={[
            { label: "Free allowance", value: `${describeAllowance(traffic)}, refilled as it is spent, and spent before bought traffic` },
            {
              label: "Scaling factor",
              value: `${traffic.readVsWriteScalingFactor}: each recipient adds ${(traffic.readVsWriteScalingFactor / 100).toLocaleString("en-US")}% of an envelope's size to its cost, rounded down`,
            },
            { label: "Base event cost", value: bytes(traffic.baseEventCost) },
            { label: "Confirmation responses", value: traffic.freeConfirmationResponses ? "free" : "charged" },
            { label: "Limits", value: traffic.enforceRateLimiting ? "enforced, so a member without traffic is refused" : "counted but not enforced" },
            { label: "Protocol version", value: view.protocolVersion ?? "not named by the store" },
            {
              label: "Synchronizer",
              value: view.synchronizerId === null ? "unknown" : <Id value={view.synchronizerId} head={14} tail={8} what="the synchronizer id" />,
            },
            { label: "In effect since", value: formatTime(view.validFrom) },
          ]}
        />
      )}
    </Card>
  );
}

// Reads MainNet's fees and prices again and keeps them in Sandtable's home: every traffic view that
// prices with them reads them again.
function RefreshPrices({ ctx }: { ctx: WebContext }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function refresh(): Promise<void> {
    setBusy(true);
    try {
      const view = await ctx.api.call(trafficRoutes.refreshPrices, {});
      ctx.cache.invalidate("traffic/");
      toast.show({
        title: "MainNet's prices refreshed",
        body:
          view.snapshot === null
            ? undefined
            : `Read ${formatTime(view.snapshot.readAt)} from ${view.snapshot.source.kind === "scan" ? view.snapshot.source.url : "its source"}.`,
        tone: "ok",
      });
    } catch (error) {
      toast.show({ title: "Prices not refreshed", body: error instanceof Error ? error.message : String(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" icon="refresh" busy={busy} onClick={() => void refresh()} title="Read MainNet's fees and prices again, and keep them in Sandtable's home">
      Refresh prices
    </Button>
  );
}

// MainNet's dated snapshot of fees and prices: what local bytes would cost there as bought traffic.
function PricesCard({ ctx, view }: { ctx: WebContext; view: PricesView }) {
  const snapshot = view.snapshot;
  const note =
    view.note === null ? null : (
      <Callout tone="warn" title="Your refreshed prices are not used">
        <p className={styles.muted}>{view.note}</p>
      </Callout>
    );
  if (snapshot === null)
    return (
      <Card title="MainNet's prices" description="What bytes cost on MainNet, from Sandtable's dated snapshot of its fees and prices.">
        <Callout tone="unknown" title="No snapshot to price with">
          <p className={styles.muted}>{view.unknown}</p>
        </Callout>
        {note}
      </Card>
    );
  const price = pricePerMb(snapshot);
  const megabyte = priceBytes(1_000_000, snapshot);
  const read = `${formatTime(snapshot.readAt)}, ${view.ageDays === 0 ? "today" : `${view.ageDays} ${view.ageDays === 1 ? "day" : "days"} ago`}`;
  return (
    <Card
      title="MainNet's prices"
      description="Sandtable's dated snapshot of MainNet's fees and prices, used to price this network's bytes. On MainNet a transaction also goes to more mediators, which this pricing leaves out."
      actions={
        <>
          {view.stale ? (
            <Badge tone="warn" glyph="triangle" title={`Read more than ${STALE_AFTER_DAYS} days ago. Refresh the prices to read them again.`}>
              older than {STALE_AFTER_DAYS} days
            </Badge>
          ) : null}
          <RefreshPrices ctx={ctx} />
        </>
      }
    >
      {note}
      <KeyValue
        items={[
          { label: "Read", value: read },
          { label: "Kept in", value: view.origin === "refreshed" ? "Sandtable's home, from your refresh" : "This version of Sandtable" },
          {
            label: "From",
            value: snapshot.source.kind === "scan" ? <span className={styles.tabular}>{snapshot.source.url}</span> : `entered by hand: ${snapshot.source.from}`,
          },
          {
            label: "Bought traffic",
            value: `${usd(price.usd)} per MB, ${coin(megabyte.coin)}: ${price.from === "round" ? `the traffic price of round ${snapshot.round.number}` : "the extra traffic price"}`,
          },
          { label: "Coin price", value: `${usd(Number(snapshot.round.amuletPrice))} per Canton Coin, round ${snapshot.round.number}` },
          {
            label: "Free allowance",
            value: `${bytes(snapshot.fees.burstAmount)} per ${Math.round(snapshot.fees.burstWindowSeconds / 60)} minutes, per participant`,
          },
          {
            label: "Smallest purchase",
            value: `${bytes(snapshot.fees.minTopupAmount)}: ${usd(megabyte.minTopup.usd)}, ${coin(megabyte.minTopup.coin)}`,
          },
          { label: "Scaling factor", value: snapshot.fees.readVsWriteScalingFactor },
          { label: "SVs", value: snapshot.svs },
          {
            label: "Assumed",
            value: (
              <span title={snapshot.assumed.why}>
                base event cost {snapshot.assumed.baseEventCost}, confirmation responses {snapshot.assumed.freeConfirmationResponses ? "free" : "charged"},
                protocol version {snapshot.assumed.protocolVersion ?? "unknown"}: not published
              </span>
            ),
          },
        ]}
      />
    </Card>
  );
}

function MembersCard({ answer, max, busy, onRefresh }: { answer: MembersTraffic; max: number | null; busy: boolean; onRefresh: () => void }) {
  const history = new Map(answer.history.map((entry) => [entry.member, entry.points]));
  const intervals = new Map(answer.intervals.map((entry) => [entry.member, entry.intervals]));
  const columns: Column<MemberView>[] = [
    {
      id: "member",
      header: "Member",
      minWidth: "12rem",
      cell: (member) => (
        <span className={styles.member}>
          <span>
            {member.unit ?? "not a unit of this network"} <span className={styles.muted}>{member.kind}</span>
          </span>
          <Id value={member.member} head={12} tail={6} what="the member id" />
        </span>
      ),
    },
    {
      id: "free",
      header: "Free allowance left",
      cell: (member) => <Allowance member={member} max={max} />,
    },
    {
      id: "bought",
      header: "Bought",
      numeric: true,
      cell: (member) => (member.unlimited ? <Badge tone="neutral">unlimited</Badge> : bytes(member.traffic.extraTrafficPurchased)),
    },
    {
      id: "used",
      header: "Bought, used",
      numeric: true,
      dropWhenNarrow: true,
      cell: (member) => bytes(member.traffic.extraTrafficConsumed),
    },
    {
      id: "rest",
      header: "Not from its transactions",
      cell: (member) =>
        member.kind === "participant" ? <Unattributed intervals={intervals.get(member.member) ?? []} /> : <span className={styles.muted}>not counted</span>,
    },
    {
      id: "trend",
      header: "Free allowance over time",
      dropWhenNarrow: true,
      cell: (member) => <Sparkline points={history.get(member.member) ?? []} max={max} name={member.unit ?? member.member} />,
    },
  ];
  return (
    <Card
      title="Members"
      description={`Every participant and mediator on the synchronizer, as the sequencer reported them at ${formatTime(answer.members[0]?.traffic.at ?? answer.readAt)}.`}
      flush
      actions={
        <Button size="sm" icon="refresh" busy={busy} onClick={onRefresh}>
          Read again
        </Button>
      }
      footer={
        <p className={styles.muted}>
          The daemon samples every {Math.round(answer.sampleEveryMs / 1000)} s while the network runs, and keeps the last two hours. The SV's participant and
          mediator have unlimited traffic. Not from its transactions: what a participant spent beyond its transactions' confirmation requests, such as ACS
          commitments and topology changes, per minute over the time it is known. It is not known while the free allowance may have been full.
        </p>
      }
    >
      {answer.unknown !== null ? (
        <Callout tone="unknown" title="The members could not be read now">
          <p className={styles.muted}>{answer.unknown}</p>
        </Callout>
      ) : null}
      <Table
        columns={columns}
        rows={answer.members}
        rowKey={(member) => member.member}
        caption="Every member's traffic"
        hideCaption
        dense
        empty={<EmptyState compact icon="traffic" title="No member read" description="The members appear once the SV's sequencer answers." />}
      />
    </Card>
  );
}

const minutes = (seconds: number): string => (seconds < 90 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`);

// A participant's traffic that its transactions do not explain, per minute, over the intervals where
// it is known.
function Unattributed({ intervals }: { intervals: readonly MemberInterval[] }) {
  if (intervals.length === 0) return <span className={styles.muted}>after two samples</span>;
  const summary = summarizeIntervals(intervals);
  if (summary.perMinute === null)
    return (
      <span className={styles.muted} title="The free allowance may have been full in every interval, which hides what was spent.">
        not known yet
      </span>
    );
  const title = `${bytes(summary.spent)} spent over ${minutes(summary.knownSeconds)}, ${bytes(summary.transactionBytes)} of it on its transactions' confirmation requests.`;
  return (
    <span className={styles.member} title={title}>
      <span className={styles.tabular}>{bytes(Math.round(summary.perMinute))}/min</span>
      <span className={styles.muted}>
        over {minutes(summary.knownSeconds)} of {minutes(summary.totalSeconds)}
      </span>
    </span>
  );
}

function Allowance({ member, max }: { member: MemberView; max: number | null }) {
  const left = member.traffic.baseTrafficRemainder;
  if (max === null) return <span className={styles.tabular}>{bytes(left)}</span>;
  return (
    <span className={styles.allowance}>
      <Meter label={`${member.unit ?? member.member}'s free allowance`} value={left} max={max} valueText={`${bytes(left)} of ${bytes(max)}`} high={1.01} />
      <span className={`${styles.muted} ${styles.tabular}`}>
        {left.toLocaleString("en-US")} of {max.toLocaleString("en-US")} bytes
      </span>
    </span>
  );
}

// One series, so no legend: the column header names it. The newest sample is marked in the accent;
// each sample has a native tooltip with its time and value, on a hit area wider than the line.
export function Sparkline({ points, max, name }: { points: readonly MemberPoint[]; max: number | null; name: string }) {
  if (points.length < 2) return <span className={styles.muted}>{points.length === 0 ? "no samples yet" : "one sample so far"}</span>;
  const width = 132;
  const height = 32;
  const pad = 5;
  const values = points.map((point) => point.baseTrafficRemainder);
  const top = max ?? Math.max(...values);
  const bottom = Math.min(0, ...values);
  const span = top - bottom || 1;
  const x = (index: number) => pad + (index * (width - 2 * pad)) / (points.length - 1);
  const y = (value: number) => pad + (1 - (value - bottom) / span) * (height - 2 * pad);
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.baseTrafficRemainder).toFixed(1)}`).join(" ");
  const last = points.at(-1) as MemberPoint;
  const label = `${name}'s free allowance over ${points.length} samples: from ${bytes(values[0] as number)} to ${bytes(last.baseTrafficRemainder)}, lowest ${bytes(Math.min(...values))}`;
  return (
    <svg className={styles.sparkline} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path className={styles.line} d={path} />
      {points.map((point, index) => (
        <g key={point.at}>
          <circle className={styles.hit} cx={x(index)} cy={y(point.baseTrafficRemainder)} r={6}>
            <title>{`${formatTime(point.at)}: ${bytes(point.baseTrafficRemainder)} free`}</title>
          </circle>
          <circle className={styles.dot} cx={x(index)} cy={y(point.baseTrafficRemainder)} r={3} />
        </g>
      ))}
      <circle className={styles.latest} cx={x(points.length - 1)} cy={y(last.baseTrafficRemainder)} r={4}>
        <title>{`${formatTime(last.at)}: ${bytes(last.baseTrafficRemainder)} free`}</title>
      </circle>
    </svg>
  );
}

// ---------------------------------------------------------------------------------------------
// A transaction

function Lookup({ onOpen }: { onOpen: (updateId: string, unit: string | null) => void }) {
  const [updateId, setUpdateId] = useState("");
  const [unit, setUnit] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (updateId.trim() !== "") onOpen(updateId.trim(), unit.trim() === "" ? null : unit.trim());
  };
  return (
    <Card title="What a transaction cost" description="Open one from an update on the Ledger screen with its Traffic button, or enter its update id here.">
      <form className={styles.lookup} onSubmit={submit}>
        <TextField label="Update id" mono spellCheck={false} value={updateId} onChange={(event) => setUpdateId(event.target.value)} />
        <TextField label="Unit" hint="Optional: the unit that holds it" spellCheck={false} value={unit} onChange={(event) => setUnit(event.target.value)} />
        <Button type="submit" disabled={updateId.trim() === ""}>
          Show
        </Button>
      </form>
    </Card>
  );
}

function check(value: boolean | null, yes: string, no: string, unknown: string) {
  if (value === null)
    return (
      <Badge tone="unknown" glyph="question">
        {unknown}
      </Badge>
    );
  return value ? (
    <Badge tone="ok" glyph="dot">
      {yes}
    </Badge>
  ) : (
    <Badge tone="warn" glyph="triangle">
      {no}
    </Badge>
  );
}

// The transaction's charge at MainNet's prices: priced, not projected.
function MainnetPrice({ traffic }: { traffic: TransactionTraffic }) {
  const mainnet = traffic.mainnet;
  if (mainnet === null) return <p className={styles.muted}>Sandtable has no snapshot of MainNet's prices to price this with. The Members tab says why.</p>;
  const priced = mainnet.priced;
  const minutes = Math.round(priced.windowSeconds / 60);
  return (
    <Card
      title="At MainNet's prices"
      description={`These ${bytes(priced.bytes)} at MainNet's fees and prices as read ${formatTime(mainnet.readAt)}. On MainNet the same transaction also goes to more mediators and costs more, which Sandtable does not project yet.`}
      actions={
        mainnet.stale ? (
          <Badge tone="warn" glyph="triangle">
            prices older than {STALE_AFTER_DAYS} days
          </Badge>
        ) : null
      }
    >
      <KeyValue
        items={[
          { label: "As bought traffic", value: <strong className={styles.tabular}>{`${usd(priced.usd)}, ${coin(priced.coin)}`}</strong> },
          {
            label: "Price",
            value: `${usd(priced.pricePerMb.usd)} per MB, ${priced.pricePerMb.from === "round" ? "the round's traffic price" : "the extra traffic price"}`,
          },
          {
            label: "Free allowance",
            value: `${priced.freePerWindow.toLocaleString("en-US")} of these per ${minutes} minutes, before a participant pays for any`,
          },
          { label: "Smallest purchase", value: `${bytes(priced.minTopup.bytes)}: ${usd(priced.minTopup.usd)}, ${coin(priced.minTopup.coin)}` },
        ]}
      />
    </Card>
  );
}

function TransactionView({ ctx, updateId, unit }: { ctx: WebContext; updateId: string; unit: string | null }) {
  const query = ctx.useQuery(trafficKeys.transaction(updateId, unit), (signal) =>
    ctx.api.call(trafficRoutes.transaction, { params: { updateId }, body: unit === null ? {} : { unit }, signal }),
  );
  if (query.data === undefined) return query.status === "error" ? <Failed query={query} what="The transaction's traffic" /> : <Skeleton lines={6} />;
  const traffic: TransactionTraffic = query.data;
  const factor = traffic.parameters.parameters?.readVsWriteScalingFactor ?? null;
  const columns: Column<EnvelopeView>[] = [
    { id: "index", header: "#", numeric: true, width: "3rem", cell: (envelope) => envelope.index },
    { id: "what", header: "What", cell: (envelope) => envelopeLabel(envelope) },
    {
      id: "informees",
      header: "Informees",
      minWidth: "12rem",
      cell: (envelope) =>
        envelope.views.length === 0 ? (
          <span className={styles.muted}>none: not a view</span>
        ) : (
          <span className={styles.parties}>
            {[...new Set(envelope.views.flatMap((view) => view.informees))].map((party) => (
              <Id key={party} value={party} head={10} tail={4} what="the party id" />
            ))}
          </span>
        ),
    },
    {
      id: "recipients",
      header: "Went to",
      cell: (envelope) =>
        envelope.recipients === null ? (
          <span className={styles.muted}>{envelope.views.length === 0 ? "the mediator, or every participant" : "unknown"}</span>
        ) : (
          envelope.recipients.units.map((unitName, index) => unitName ?? envelope.recipients?.participants[index]).join(", ")
        ),
    },
    { id: "cost", header: "Cost", numeric: true, cell: (envelope) => bytes(envelope.cost) },
    {
      id: "size",
      header: "Size, and reading it",
      numeric: true,
      cell: (envelope) =>
        envelope.size === null ? (
          <span className={styles.muted}>{envelope.recipients === null ? "not worked out" : "no size gives this cost"}</span>
        ) : (
          `${bytes(envelope.size)} + ${bytes(envelope.readCost ?? 0)}`
        ),
    },
  ];
  return (
    <div className={styles.stack}>
      <Card
        title="What it cost"
        description="What the sequencer charged the submitting participant for the transaction's confirmation request."
        actions={
          <Button size="sm" icon="refresh" busy={query.fetching} onClick={query.refetch}>
            Read again
          </Button>
        }
      >
        <KeyValue
          items={[
            { label: "Charged", value: <strong className={styles.tabular}>{bytes(traffic.totalCost)}</strong> },
            {
              label: "To",
              value:
                traffic.submittingParticipant === null
                  ? "unknown, because the mediator's verdict was not read"
                  : (traffic.submittingParticipant.unit ?? traffic.submittingParticipant.participant),
            },
            { label: "Update", value: <Id value={traffic.updateId} head={12} tail={6} what="the update id" /> },
            { label: "Read on", value: traffic.unit },
            { label: "Record time", value: <span title={traffic.recordTime}>{formatTime(traffic.recordTime)}</span> },
            { label: "Scaling factor", value: factor ?? "unknown" },
          ]}
        />
        <div className={styles.checks}>
          {check(traffic.checks.addsUp, "envelopes add up to the charge", "envelopes do not add up to the charge", "")}
          {check(traffic.checks.everyViewOnce, "every view on one envelope", "a view is not on exactly one envelope", "views unknown")}
          {check(traffic.checks.sizesFit, "every view envelope has a size", "a view envelope's cost has no size", "sizes not worked out")}
        </div>
      </Card>
      <MainnetPrice traffic={traffic} />
      {traffic.unknowns.length > 0 ? (
        <Callout tone="unknown" title="Not everything could be read">
          {traffic.unknowns.map((line) => (
            <p key={line} className={styles.muted}>
              {line}
            </p>
          ))}
        </Callout>
      ) : null}
      <Card
        title="Envelopes"
        description="Each envelope costs its size plus the scaling factor's share of its size for each participant it goes to. The sequencer reports the cost, and the size shown is the one that gives that cost for the participants hosting the view's informees."
        flush
      >
        <Table
          columns={columns}
          rows={traffic.envelopes}
          rowKey={(envelope) => String(envelope.index)}
          caption="The transaction's envelopes"
          hideCaption
          dense
        />
      </Card>
    </div>
  );
}
