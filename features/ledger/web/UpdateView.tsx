// One update as a unit's node returns it: for the whole validator, or with one party's filter. The
// index is not used here: the node is the source of truth for a party's view (PLAN.md section 8.2).

import { useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  cx,
  Icon,
  Id,
  IconButton,
  KeyValue,
  StatusGlyph,
  Table,
  type Column,
  type KeyValueItem,
} from "@sandtable/ui";
import type { LedgerEvent, LedgerUpdate, WebContext } from "@sandtable/model";
import {
  appsOfUpdate,
  buildEventTree,
  count,
  countEvents,
  decodeArguments,
  decodeChoiceValue,
  eventTitle,
  ledgerHref,
  ledgerKeys,
  ledgerRoutes,
  presentEventKind,
  presentResult,
  PRIVACY_PATH,
  privacySearch,
  shortParty,
  templateName,
  unitLocation,
  type EventNode,
  type TemplateTypesResponse,
  type UnitUpdateResult,
  type UpdateLookup,
} from "../shared/index.ts";
import { AppTags, ContractLink, formatTime, Parties, Pending, RefreshNote, UpdateKindBadge, useLedgerNav, WorkflowTags } from "./parts.tsx";
import { DecodedView, useTemplateTypes } from "./Values.tsx";
import styles from "./LedgerScreen.module.css";

interface UpdateViewProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  updateId: string;
  onBack: () => void;
  // Opens the same update as seen by a party, or on another unit.
  onViewAs: (party: string | null) => void;
  onOpenOn: (unit: string) => void;
  // Words above the update, such as how `updates/latest` found it.
  note?: ReactNode;
}

// The privacy view of an update, and the lineage of it on a unit: real links, so a guide's
// reader finds them and can open them in a tab of their own.
// The traffic feature's page for the transaction, by its address: /traffic/transactions/<id>?unit=.
function trafficHref(updateId: string, unit: string): string {
  return `/traffic/transactions/${encodeURIComponent(updateId)}?${new URLSearchParams({ unit }).toString()}`;
}

export function privacyHref(base: string, updateId: string): string {
  return `${base}${PRIVACY_PATH}${privacySearch([updateId])}`;
}

export function lineageHref(base: string, unit: string, party: string | null, updateId: string): string {
  return ledgerHref(base, unitLocation(unit, { party, updateId, lineage: true }));
}

export function UpdateView({ ctx, unit, party, updateId, onBack, onViewAs, onOpenOn, note }: UpdateViewProps) {
  const nav = useLedgerNav();
  const query = ctx.useQuery(ledgerKeys.lookup(updateId, unit, party), (signal) =>
    ctx.api.call(ledgerRoutes.lookup, { params: { updateId }, body: { unit, party: party ?? undefined }, signal }),
  );
  const result = query.data?.results[0];

  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <Button variant="ghost" icon="chevron-left" onClick={onBack}>
          Back to the list
        </Button>
        <div className={styles.toolbarGroup}>
          {party ? (
            <Button size="sm" variant="ghost" onClick={() => onViewAs(null)}>
              View as the whole validator
            </Button>
          ) : null}
          <ButtonLink size="sm" variant="secondary" iconEnd="chevron-right" href={lineageHref(nav.base, unit, party, updateId)} onNavigate={nav.navigate}>
            Lineage
          </ButtonLink>
          <ButtonLink size="sm" variant="secondary" icon="search" href={privacyHref(nav.base, updateId)} onNavigate={nav.navigate}>
            Privacy view
          </ButtonLink>
          <ButtonLink size="sm" variant="secondary" icon="traffic" href={trafficHref(updateId, unit)} onNavigate={nav.navigate}>
            Traffic cost
          </ButtonLink>
        </div>
      </div>
      {note}
      <RefreshNote query={query} />
      <Card
        title="Update"
        description={`As ${unit}'s node returns it ${party ? `for ${shortParty(party)}` : "for every party it hosts"}.`}
        actions={<IconButton icon="refresh" size="sm" variant="secondary" label="Read the update again" busy={query.fetching} onClick={query.refetch} />}
      >
        <div className={styles.stack}>
          <KeyValue
            items={[
              { label: "Update id", value: <Id value={updateId} head={16} tail={10} what="the update id" /> },
              ...(query.data?.workflows === undefined
                ? []
                : [{ label: "Workflow step", value: <WorkflowLine unit={unit} workflows={query.data.workflows} /> }]),
            ]}
          />
          {result ? <Outcome ctx={ctx} unit={unit} result={result} party={party} onViewAs={onViewAs} /> : <Pending query={query} what="the update" lines={6} />}
        </div>
      </Card>
      <Elsewhere ctx={ctx} updateId={updateId} party={party} current={unit} onOpenOn={onOpenOn} />
    </div>
  );
}

// The workflow steps the update was matched to on this unit, legs included, or why that is not known.
function WorkflowLine({ unit, workflows }: { unit: string; workflows: NonNullable<UpdateLookup["workflows"]> }) {
  const labels = workflows.labels[unit];
  if (labels !== undefined) return <WorkflowTags labels={labels} legs />;
  const reason = workflows.unknown[unit];
  return <span className={styles.muted}>{reason === undefined ? "none" : `unknown: ${reason}`}</span>;
}

function Outcome({
  ctx,
  unit,
  result,
  party,
  onViewAs,
}: {
  ctx: WebContext;
  unit: string;
  result: UnitUpdateResult;
  party: string | null;
  onViewAs: (party: string | null) => void;
}) {
  if (result.outcome !== "found") {
    const p = presentResult(result, party);
    return (
      <Callout tone={p.tone} glyph={p.glyph} title={p.label === "unknown" ? "Unknown" : "Not found on this node"}>
        <div className={styles.stackTight}>
          <p className={styles.reason}>{p.text}</p>
          {result.outcome === "not-found" ? (
            <p className={styles.reason}>
              Part of the transaction may still have reached this participant. A participant that has not caught up yet, or one whose party only fetched a
              contract, has no events to return.
            </p>
          ) : null}
        </div>
      </Callout>
    );
  }
  return <Found ctx={ctx} unit={unit} update={result.update} onViewAs={onViewAs} />;
}

interface TreeContext {
  unit: string;
  types: Map<string, TemplateTypesResponse> | undefined;
  onViewAs: (party: string | null) => void;
}

function Found({ ctx, unit, update, onViewAs }: { ctx: WebContext; unit: string; update: LedgerUpdate; onViewAs: (party: string | null) => void }) {
  const h = update.header;
  const counts = countEvents(update.events);
  const tree = buildEventTree(update.events);
  const types = useTemplateTypes(
    ctx,
    update.events.map((event) => event.templateId),
  );
  const context: TreeContext = { unit, types, onViewAs };
  const appFilter = ctx.useAppFilter();
  return (
    <div className={styles.stack}>
      <KeyValue
        layout="stacked"
        items={[
          { label: "Offset", value: h.offset, mono: true },
          { label: "Record time", value: <span title={h.recordTime}>{formatTime(h.recordTime)}</span> },
          { label: "Kind", value: <UpdateKindBadge kind={h.kind} /> },
          ...(appFilter.apps.length === 0
            ? []
            : [{ label: "Apps", value: <AppTags apps={appsOfUpdate(appFilter, { units: [unit], updates: [update] })} filter={appFilter} /> }]),
          { label: "Synchronizer", value: <Id value={h.synchronizerId} head={10} tail={6} what="the synchronizer id" /> },
          { label: "Command id", value: h.commandId ? <Id value={h.commandId} head={10} tail={6} what="the command id" /> : "none" },
          { label: "Workflow id", value: h.workflowId ?? "none" },
          { label: "Paid traffic", value: h.paidTrafficCost === null ? "not reported" : `${h.paidTrafficCost} bytes` },
        ]}
      />
      <div className={styles.summary}>
        <span>
          {count(counts.created, "created event")}, {count(counts.exercised, "exercised event")}, {count(counts.archived, "archived event")}
        </span>
        <span className={styles.inline}>
          Witnesses <Parties ids={h.witnesses} onSelect={onViewAs} />
        </span>
      </div>
      <ContractsChanged unit={unit} update={update} />
      {tree.hidden > 0 ? (
        <p className={styles.hidden}>
          <Icon name="info" size={14} />
          {count(tree.hidden, "event")} this update caused are not in this view.
        </p>
      ) : null}
      {tree.roots.length === 0 ? <p className={styles.muted}>No events in this view.</p> : <EventList nodes={tree.roots} context={context} />}
    </div>
  );
}

// The contracts the transaction created and those it archived, each linked to its contract page.
function ContractsChanged({ unit, update }: { unit: string; update: LedgerUpdate }) {
  const created = update.events.filter((e) => e.kind === "created");
  const archived = update.events.filter((e) => e.kind === "archived" || (e.kind === "exercised" && e.consuming));
  const used = update.events.filter((e) => e.kind === "exercised" && !e.consuming && !archived.some((a) => a.contractId === e.contractId));
  if (created.length + archived.length + used.length === 0) return null;
  const list = (events: readonly LedgerEvent[]) => (
    <span className={styles.contractList}>
      {[...new Map(events.map((e) => [e.contractId, e])).values()].map((e) => (
        <span key={e.contractId} className={styles.inline}>
          <span>{templateName(e.templateId)}</span>
          <ContractLink unit={unit} contractId={e.contractId} templateId={e.templateId} />
        </span>
      ))}
    </span>
  );
  const items: KeyValueItem[] = [];
  if (created.length > 0) items.push({ label: "Created", value: list(created) });
  if (archived.length > 0) items.push({ label: "Archived", value: list(archived) });
  if (used.length > 0) items.push({ label: "Used, not archived", value: list(used) });
  return (
    <div className={styles.changed}>
      <h3 className={styles.flowHeading}>Contracts it changed</h3>
      <KeyValue items={items} />
    </div>
  );
}

function EventList({ nodes, context, nested = false }: { nodes: EventNode[]; context: TreeContext; nested?: boolean }) {
  return (
    <ol className={cx(styles.tree, nested && styles.children)} aria-label={nested ? "Consequences" : "Events"}>
      {nodes.map((node) => (
        <li key={node.event.eventId} className={cx(styles.node, node.children.length > 0 && styles.hasChildren)}>
          <EventEntry node={node} context={context} />
          {node.children.length > 0 ? <EventList nodes={node.children} context={context} nested /> : null}
        </li>
      ))}
    </ol>
  );
}

function EventEntry({ node, context }: { node: EventNode; context: TreeContext }) {
  const { unit, types: allTypes, onViewAs } = context;
  const nav = useLedgerNav();
  const e = node.event;
  const types = allTypes?.get(e.templateId);
  const source = types?.status === "read" ? types.source : null;
  const kind = presentEventKind(e.kind);
  const facts: KeyValueItem[] = [
    { label: "Template", value: <Id value={e.templateId} head={14} tail={30} what="the template id" /> },
    { label: "Witnesses", value: <Parties ids={e.witnesses} onSelect={onViewAs} /> },
  ];
  if (e.kind === "created") {
    facts.push({ label: "Signatories", value: <Parties ids={e.signatories} onSelect={onViewAs} /> });
    facts.push({ label: "Observers", value: <Parties ids={e.observers} onSelect={onViewAs} /> });
  }
  if (e.kind === "exercised") {
    facts.push({ label: "Acting parties", value: <Parties ids={e.actingParties} onSelect={onViewAs} /> });
    facts.push({ label: "Consuming", value: e.consuming ? "yes" : "no" });
  }
  const details: [string, ReactNode][] =
    e.kind === "created"
      ? [["Arguments", <DecodedView decoded={decodeArguments(e.payload, types, nav.isParty)} raw={e.payload} unit={unit} source={source} />]]
      : e.kind === "exercised"
        ? [
            [
              "Choice argument",
              <DecodedView decoded={decodeChoiceValue(e.argument, types, e.choice, "argument", nav.isParty)} raw={e.argument} unit={unit} source={source} />,
            ],
            [
              "Result",
              <DecodedView decoded={decodeChoiceValue(e.result, types, e.choice, "result", nav.isParty)} raw={e.result} unit={unit} source={source} />,
            ],
          ]
        : [];
  return (
    <>
      <span className={cx(styles.marker, kind.tone === "ok" ? styles.toneOk : styles.toneNeutral)}>
        <StatusGlyph shape={kind.glyph} />
      </span>
      <div className={styles.event}>
        <div className={styles.eventHead}>
          <span className={styles.inline}>
            <h3 className={styles.eventTitle} title={e.templateId}>
              {eventTitle(e)}
            </h3>
            <Badge tone={kind.tone} size="sm">
              {kind.label}
            </Badge>
          </span>
          <span className={styles.inline}>
            <span className={styles.cellNote}>contract</span>
            <ContractLink unit={unit} contractId={e.contractId} templateId={e.templateId} />
          </span>
        </div>
        <KeyValue items={facts} />
        {details.length > 0 ? (
          <div className={styles.disclosures}>
            {details.map(([label, body]) => (
              <details key={label} className={styles.disclosure} open={label === "Arguments" || undefined}>
                <summary>{label}</summary>
                {body}
              </details>
            ))}
          </div>
        ) : null}
        {node.hiddenChildren > 0 ? (
          <p className={styles.hidden}>
            <Icon name="info" size={14} />
            {count(node.hiddenChildren, "consequence")} not in this view.
          </p>
        ) : null}
      </div>
    </>
  );
}

// The same update id on every participant unit. Offsets differ per participant; the update id and
// record time do not (spike, F19).
function Elsewhere({
  ctx,
  updateId,
  party,
  current,
  onOpenOn,
}: {
  ctx: WebContext;
  updateId: string;
  party: string | null;
  current: string;
  onOpenOn: (unit: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const query = ctx.useQuery(
    ledgerKeys.lookup(updateId, null, party),
    (signal) => ctx.api.call(ledgerRoutes.lookup, { params: { updateId }, body: { party: party ?? undefined }, signal }),
    { enabled: open },
  );
  const columns: Column<UnitUpdateResult>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (r) => (
        <span className={styles.inline}>
          <span>{r.unit}</span>
          {r.unit === current ? (
            <Badge tone="neutral" size="sm">
              this one
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "outcome",
      header: "Answer",
      cell: (r) => {
        const p = presentResult(r, party);
        return (
          <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.text}>
            {p.label}
          </Badge>
        );
      },
    },
    {
      id: "offset",
      header: "Offset there",
      numeric: true,
      cell: (r) => (r.outcome === "found" ? <span className={styles.mono}>{r.update.header.offset}</span> : null),
    },
    {
      id: "events",
      header: "Events",
      cell: (r) => (r.outcome === "found" ? r.update.events.length : r.outcome === "unknown" ? <span className={styles.muted}>{r.reason}</span> : null),
    },
  ];
  const results = open ? query.data : undefined;
  return (
    <>
      {open ? <RefreshNote query={query} /> : null}
      <Card
        title="On other units"
        level={3}
        description={`Ask every participant for this update id${party ? `, as ${shortParty(party)}` : ""}. The update id is the same on every participant, but offsets differ.`}
        flush={results !== undefined}
        actions={
          <Button size="sm" icon={open ? "refresh" : "search"} onClick={() => (open ? query.refetch() : setOpen(true))} busy={query.fetching}>
            {open ? "Ask again" : "Ask every unit"}
          </Button>
        }
        footer={
          results !== undefined ? (
            <p className={styles.footerText}>
              "Not found" is the node's answer at the time it was asked. A unit that has not caught up yet gives the same answer, and so does one whose party
              only fetched a contract. The privacy view tells these cases apart when the nodes give enough evidence.
            </p>
          ) : undefined
        }
      >
        {!open ? null : results !== undefined ? (
          <Table
            columns={columns}
            rows={results.results}
            rowKey={(r) => r.unit}
            caption="What each unit's node answered"
            hideCaption
            dense
            onRowSelect={(r) => onOpenOn(r.unit)}
          />
        ) : (
          <Pending query={query} what="the other units' answers" lines={3} />
        )}
      </Card>
    </>
  );
}
