// The workflow around a transaction (`/units/<unit>/updates/<updateId>/workflow`): the transactions
// that created the contracts it used, the transaction itself, and the transactions that later used
// the contracts it created. Read from this unit's node first; where its view ends (it never saw a
// contract created, or hosts no stakeholder of one it saw created), the other units are asked, and
// the page says so.

import { Badge, Button, ButtonLink, Callout, Card, Icon, Table, type Column } from "@sandtable/ui";
import type { WebContext } from "@sandtable/model";
import {
  describeStepEvent,
  eventTitle,
  ledgerHref,
  ledgerKeys,
  ledgerRoutes,
  PRIVACY_PATH,
  privacySearch,
  shortId,
  templateName,
  unitLocation,
  type WorkflowContract,
  type WorkflowStep,
} from "../shared/index.ts";
import { ContractLink, formatTime, Link, partyLabel, Pending, RefreshNote, UpdateLink, useLedgerNav } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

interface WorkflowViewProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  updateId: string;
}

export function WorkflowView({ ctx, unit, party, updateId }: WorkflowViewProps) {
  const nav = useLedgerNav();
  const query = ctx.useQuery(ledgerKeys.workflow(unit, party, updateId), (signal) =>
    ctx.api.call(ledgerRoutes.workflow, { params: { unit, updateId }, body: { party: party ?? undefined }, signal }),
  );
  const flow = query.data;
  const all = flow ? [...flow.before.map((s) => s.updateId), updateId, ...flow.after.map((s) => s.updateId)] : [updateId];

  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <ButtonLink variant="ghost" icon="chevron-left" href={ledgerHref(nav.base, unitLocation(unit, { party, updateId }))} onNavigate={nav.navigate}>
          Back to the transaction
        </ButtonLink>
        <div className={styles.toolbarGroup}>
          <ButtonLink
            size="sm"
            variant="secondary"
            icon="search"
            href={`${nav.base}${PRIVACY_PATH}${privacySearch(all.slice(0, 12))}`}
            onNavigate={nav.navigate}
          >
            {flow === undefined ? "Privacy view" : `Privacy view of ${all.length > 12 ? "the first 12" : `all ${all.length}`}`}
          </ButtonLink>
          <Button size="sm" icon="refresh" variant="secondary" busy={query.fetching} onClick={query.refetch}>
            Read again
          </Button>
        </div>
      </div>
      <RefreshNote query={query} />
      {!flow ? (
        <Pending query={query} what="the workflow" lines={8} />
      ) : (
        <>
          <Card
            title="Workflow"
            description={`The transactions around ${shortId(updateId, 14)}, as ${unit}'s node returns them${party === null ? "" : ` for ${partyLabel(nav, party)}`}. Where ${unit}'s view ends, the other units were asked, as the whole validator.`}
          >
            <ol className={styles.flow} aria-label="Transactions, oldest first">
              <FlowSection title="Before" empty="No contract it used came from a transaction found here." steps={flow.before} current={unit} party={party} />
              <li className={styles.flowCurrent}>
                <h3 className={styles.flowHeading}>This transaction</h3>
                <div className={styles.flowStep}>
                  <div className={styles.inline}>
                    <UpdateLink unit={unit} updateId={updateId} party={party} />
                    <span className={styles.muted}>
                      offset {flow.update.header.offset} on {unit}, {formatTime(flow.update.header.recordTime)}
                    </span>
                  </div>
                  <ul className={styles.flowEvents}>
                    {flow.update.events.map((event) => (
                      <li key={event.eventId}>
                        {eventTitle(event)} <ContractLink unit={unit} contractId={event.contractId} templateId={event.templateId} />
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
              <FlowSection title="After" empty="No later transaction found here used a contract it created." steps={flow.after} current={unit} party={party} />
            </ol>
          </Card>
          <Contracts unit={unit} contracts={flow.contracts} />
        </>
      )}
    </div>
  );
}

function FlowSection({ title, empty, steps, current, party }: { title: string; empty: string; steps: WorkflowStep[]; current: string; party: string | null }) {
  return (
    <li className={styles.flowSection}>
      <h3 className={styles.flowHeading}>{title}</h3>
      {steps.length === 0 ? (
        <p className={styles.muted}>{empty}</p>
      ) : (
        <ol className={styles.flowSteps}>
          {steps.map((step) => {
            // Open it where this unit has it, or on the first unit that does.
            const here = step.seenOn.find((seen) => seen.unit === current) ?? step.seenOn[0];
            return (
              <li key={step.updateId} className={styles.flowStep}>
                <div className={styles.inline}>
                  {here ? <UpdateLink unit={here.unit} updateId={step.updateId} party={here.unit === current ? party : null} /> : null}
                  <span className={styles.muted}>{formatTime(step.recordTime)}</span>
                </div>
                <ul className={styles.flowEvents}>
                  {step.events.map((event) => (
                    <li key={`${event.contractId}/${event.kind}`}>
                      {describeStepEvent(event)} <ContractLink unit={here?.unit ?? current} contractId={event.contractId} templateId={event.templateId} />
                    </li>
                  ))}
                </ul>
                <span className={styles.inline}>
                  <span className={styles.cellNote}>seen on</span>
                  {step.seenOn.map((seen) => (
                    <Badge key={seen.unit} tone={seen.unit === current ? "ok" : "neutral"} size="sm" title={`Offset ${seen.offset} on ${seen.unit}`}>
                      {seen.unit} · {seen.offset}
                    </Badge>
                  ))}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </li>
  );
}

function Contracts({ unit, contracts }: { unit: string; contracts: WorkflowContract[] }) {
  const nav = useLedgerNav();
  const columns: Column<WorkflowContract>[] = [
    {
      id: "contract",
      header: "Contract",
      minWidth: "9rem",
      verticalAlign: "top",
      cell: (c) => <ContractLink unit={unit} contractId={c.contractId} templateId={c.templateId} />,
    },
    {
      id: "template",
      header: "Template",
      minWidth: "11rem",
      verticalAlign: "top",
      cell: (c) => (
        <Link
          href={ledgerHref(nav.base, unitLocation(unit, { tab: "contracts" }), `?${new URLSearchParams({ template: templateName(c.templateId) }).toString()}`)}
          title={c.templateId}
        >
          {templateName(c.templateId)}
        </Link>
      ),
    },
    {
      id: "role",
      header: "Here it was",
      verticalAlign: "top",
      cell: (c) => (
        <Badge tone="neutral" size="sm">
          {c.role === "input" ? "used" : "created"}
        </Badge>
      ),
    },
    {
      id: "found",
      header: "Found",
      minWidth: "9rem",
      verticalAlign: "top",
      cell: (c) =>
        c.events.length === 0 ? (
          <span className={styles.muted}>{c.role === "input" ? "its creation: not found" : "no later use"}</span>
        ) : (
          <span className={styles.cellStack}>
            {c.events.map((entry) => (
              <span key={`${entry.unit}/${entry.updateId}/${entry.event.eventId}`} className={styles.inline}>
                {entry.event.kind === "created" ? "created" : entry.event.kind === "exercised" ? entry.event.choice : "archived"}
                <span className={styles.muted}>on {entry.unit}</span>
              </span>
            ))}
          </span>
        ),
    },
    {
      id: "ends",
      header: "Where the view ends",
      minWidth: "16rem",
      verticalAlign: "top",
      cell: (c) =>
        c.ends.length === 0 ? (
          <span className={styles.muted}>nothing missing</span>
        ) : (
          <ul className={styles.gapList}>
            {c.ends.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ),
    },
  ];
  const ended = contracts.some((c) => c.searchedElsewhere.length > 0);
  return (
    <Card
      title="Contracts"
      level={3}
      description="Each contract the transaction used or created, what was found about it, and where the view ends."
      flush
      footer={
        ended ? (
          <p className={styles.hidden}>
            <Icon name="info" size={14} />
            Some contracts were looked up on other units, read as the whole validator, because {unit}'s view ended.
          </p>
        ) : undefined
      }
    >
      {contracts.length === 0 ? (
        <div className={styles.cardPad}>
          <Callout tone="neutral" title="No contracts in this view">
            <p className={styles.reason}>The transaction as this unit returns it has no events.</p>
          </Callout>
        </div>
      ) : (
        <Table columns={columns} rows={contracts} rowKey={(c) => c.contractId} caption="Contracts of the workflow" hideCaption dense />
      )}
    </Card>
  );
}
