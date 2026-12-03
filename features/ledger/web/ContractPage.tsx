// One contract's lifecycle on a unit (`/units/<unit>/contracts/<contractId>`): the transaction that
// created it, its signatories, observers, and stakeholders by alias, its fields, every exercise, the
// transaction and choice that archived it, whether it is active, and which validators see it. Every
// event comes from the node; what the search did not cover is said. Which validators see it is the
// privacy view's question, asked about the transaction that created it.

import { Badge, Button, ButtonLink, Callout, Card, cx, Icon, Id, KeyValue, StatusGlyph, Table, type Column } from "@sandtable/ui";
import type { LedgerEvent, WebContext } from "@sandtable/model";
import {
  contractSights,
  decodeArguments,
  decodeChoiceValue,
  ledgerHref,
  ledgerKeys,
  ledgerRoutes,
  presentContractState,
  presentSight,
  PRIVACY_PATH,
  privacySearch,
  splitTemplateId,
  templateName,
  templateSearch,
  unitLocation,
  type ContractEvent,
  type ContractSight,
  type SearchCoverage,
  type TemplateTypesResponse,
} from "../shared/index.ts";
import { errorMessage, formatTime, Link, Parties, partyLabel, Pending, RefreshNote, UpdateLink, useLedgerNav } from "./parts.tsx";
import { DecodedView, useTemplateTypes } from "./Values.tsx";
import styles from "./LedgerScreen.module.css";

interface ContractPageProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  contractId: string;
  // The template, when the link knew it, so only updates that touch it are read.
  template: string | null;
  // The other participant units, to look there when this one does not hold the contract.
  units: string[];
}

export function ContractPage({ ctx, unit, party, contractId, template, units }: ContractPageProps) {
  const nav = useLedgerNav();
  const query = ctx.useQuery(ledgerKeys.contract(unit, party, contractId, template), (signal) =>
    ctx.api.call(ledgerRoutes.contract, { params: { unit, contractId }, body: { party: party ?? undefined, template: template ?? undefined }, signal }),
  );
  const life = query.data;
  const templateId = life?.templateId ?? (template !== null && splitTemplateId(template) !== null ? template : null);
  const types = useTemplateTypes(ctx, templateId === null ? [] : [templateId]);
  const templateTypes = templateId === null ? undefined : types?.get(templateId);
  const source = templateTypes?.status === "read" ? templateTypes.source : null;
  const backHref = ledgerHref(nav.base, unitLocation(unit, { party, tab: "contracts" }), templateSearch(templateId === null ? null : templateName(templateId)));

  const createdIn = life?.created ?? null;
  const archivedIn = life?.archived ?? null;
  const toolbar = (
    <div className={styles.toolbar}>
      <Link href={backHref} className={styles.backLink}>
        <Icon name="chevron-left" size={14} />
        {templateId === null ? "Active contracts" : `Active ${templateName(templateId)} contracts`}
      </Link>
      <div className={styles.toolbarGroup}>
        {createdIn !== null ? (
          <ButtonLink
            size="sm"
            variant="secondary"
            icon="search"
            href={`${nav.base}${PRIVACY_PATH}${privacySearch([createdIn.updateId, ...(archivedIn ? [archivedIn.updateId] : [])])}`}
            onNavigate={nav.navigate}
          >
            Privacy view
          </ButtonLink>
        ) : null}
        <Button size="sm" icon="refresh" variant="secondary" busy={query.fetching} onClick={query.refetch}>
          Search again
        </Button>
      </div>
    </div>
  );
  if (!life) {
    return (
      <div className={styles.stack}>
        {toolbar}
        <Pending query={query} what="the contract's lifecycle" lines={8} />
      </div>
    );
  }

  const created = life.created?.event.kind === "created" ? life.created.event : null;
  const state = presentContractState(life.state, unit);
  const stakeholders = created ? [...new Set([...created.signatories, ...created.observers])] : [];
  const whose = party === null ? `as ${unit}'s node returns it` : `as ${unit}'s node returns it for ${partyLabel(nav, party)}`;

  return (
    <div className={styles.stack}>
      {toolbar}
      <RefreshNote query={query} />
      <div className={styles.columns}>
        <div className={styles.stack}>
          <Card
            title={templateId === null ? "Contract" : (splitTemplateId(templateId)?.entity ?? templateName(templateId))}
            description={`${templateId === null ? "One contract" : `A ${templateName(templateId)} contract`}, ${whose}.`}
          >
            <div className={styles.stack}>
              <KeyValue
                items={[
                  { label: "Contract", value: <Id value={contractId} head={14} tail={8} what="the contract id" /> },
                  {
                    label: "Template",
                    value:
                      templateId === null ? (
                        <span className={styles.muted}>not known</span>
                      ) : (
                        <Id value={templateId} head={10} tail={28} what="the template id" />
                      ),
                  },
                  {
                    label: "State",
                    value: (
                      <span className={styles.cellStack}>
                        <Badge tone={state.tone} glyph={state.glyph} title={state.text}>
                          {state.label}
                        </Badge>
                        <span className={styles.reason}>{state.text}</span>
                      </span>
                    ),
                  },
                  {
                    label: "Created",
                    value: life.created ? (
                      <span className={styles.inline}>
                        <UpdateLink unit={unit} updateId={life.created.updateId} party={party} />
                        <span className={styles.muted}>
                          offset {life.created.offset}, {formatTime(life.created.recordTime)}
                        </span>
                      </span>
                    ) : (
                      <span className={styles.muted}>not found in what was searched</span>
                    ),
                  },
                  { label: "Signatories", value: created ? <Parties ids={created.signatories} /> : <span className={styles.muted}>not known</span> },
                  { label: "Observers", value: created ? <Parties ids={created.observers} /> : <span className={styles.muted}>not known</span> },
                  { label: "Stakeholders", value: created ? <Parties ids={stakeholders} /> : <span className={styles.muted}>not known</span> },
                ]}
              />
            </div>
          </Card>
          <Card title="Fields" level={3} description="The arguments the contract was created with.">
            {created ? (
              <DecodedView decoded={decodeArguments(created.payload, templateTypes, nav.isParty)} raw={created.payload} unit={unit} source={source} />
            ) : (
              <p className={styles.muted}>Not known, because the transaction that created it was not found.</p>
            )}
          </Card>
          <Card title="Lifecycle" level={3} description="Every event on the contract the node returned, oldest first.">
            <Timeline
              unit={unit}
              party={party}
              events={[...(life.created ? [life.created] : []), ...life.uses]}
              archived={life.archived}
              types={templateTypes}
            />
            {life.state.kind === "active" ? (
              <p className={styles.timelineEnd}>
                <StatusGlyph shape="dot" /> Still active at offset {life.state.atOffset}.
              </p>
            ) : null}
          </Card>
          <Coverage coverage={life.coverage} unit={unit} />
          {life.created === null && units.some((other) => other !== unit) ? (
            <Card title="On other units" level={3} description="Open the same contract id on another unit, which searches that unit's history.">
              <div className={styles.toolbarGroup}>
                {units
                  .filter((other) => other !== unit)
                  .map((other) => (
                    <Link
                      key={other}
                      href={ledgerHref(nav.base, unitLocation(other, { tab: "contracts", contractId }), templateSearch(template))}
                      className={styles.unitLink}
                    >
                      {other}
                    </Link>
                  ))}
              </div>
            </Card>
          ) : null}
        </div>
        <div className={styles.stack}>{life.created ? <WhoSees ctx={ctx} unit={unit} contractId={contractId} updateId={life.created.updateId} /> : null}</div>
      </div>
    </div>
  );
}

function Timeline({
  unit,
  party,
  events,
  archived,
  types,
}: {
  unit: string;
  party: string | null;
  events: ContractEvent[];
  archived: ContractEvent | null;
  types: TemplateTypesResponse | undefined;
}) {
  const nav = useLedgerNav();
  if (events.length === 0) return <p className={styles.muted}>No event on this contract was found.</p>;
  return (
    <ol className={styles.tree} aria-label="Events on the contract">
      {events.map((entry) => {
        const e = entry.event;
        const ends = archived !== null && entry.updateId === archived.updateId && entry.event.kind !== "created";
        return (
          <li key={`${entry.updateId}/${e.eventId}`} className={styles.node}>
            <span className={cx(styles.marker, e.kind === "created" ? styles.toneOk : styles.toneNeutral)}>
              <StatusGlyph shape={e.kind === "created" ? "dot" : e.kind === "archived" ? "square" : "diamond"} />
            </span>
            <div className={styles.event}>
              <div className={styles.eventHead}>
                <h3 className={styles.eventTitle}>{lifecycleTitle(e)}</h3>
                {ends ? (
                  <Badge tone="neutral" glyph="square" size="sm">
                    archived it
                  </Badge>
                ) : null}
              </div>
              <p className={styles.inline}>
                <span className={styles.muted}>in</span>
                <UpdateLink unit={unit} updateId={entry.updateId} party={party} />
                <span className={styles.muted}>
                  at offset {entry.offset}, {formatTime(entry.recordTime)}
                </span>
              </p>
              {e.kind === "exercised" ? (
                <>
                  <KeyValue items={[{ label: "Acting parties", value: <Parties ids={e.actingParties} /> }]} />
                  <details className={styles.disclosure}>
                    <summary>Choice argument</summary>
                    <DecodedView
                      decoded={decodeChoiceValue(e.argument, types, e.choice, "argument", nav.isParty)}
                      raw={e.argument}
                      unit={unit}
                      source={types?.status === "read" ? types.source : null}
                    />
                  </details>
                </>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function lifecycleTitle(event: LedgerEvent): string {
  switch (event.kind) {
    case "created":
      return "Created";
    case "archived":
      return "Archived";
    case "exercised":
      return `${event.consuming ? "Exercised" : "Exercised, non-consuming,"} ${event.choice}`;
  }
}

// What the search covered: quiet when it covered everything, a callout otherwise.
export function Coverage({ coverage, unit }: { coverage: SearchCoverage; unit: string }) {
  const { read, gaps, range, template } = coverage;
  if (gaps.length === 0)
    return (
      <p className={styles.muted}>
        Searched {unit}'s updates{range === null ? "" : ` from offset ${range.from} to ${range.to}`}
        {template === null ? "" : ` that touch ${templateName(template)}`}. Sandtable's index pointed to {read} of them, which were read from the node.
      </p>
    );
  return (
    <Callout tone="unknown" title="What the search did not cover">
      <ul className={styles.gapList}>
        {gaps.map((gap) => (
          <li key={gap}>{gap}</li>
        ))}
      </ul>
    </Callout>
  );
}

// Which validators see the contract: the privacy view's row for the transaction that created it.
function WhoSees({ ctx, unit, contractId, updateId }: { ctx: WebContext; unit: string; contractId: string; updateId: string }) {
  const query = ctx.useQuery(ledgerKeys.privacy([updateId]), (signal) => ctx.api.call(ledgerRoutes.privacy, { params: { updateId }, signal }));
  const columns: Column<ContractSight>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (s) => (
        <span className={styles.inline}>
          <span>{s.unit}</span>
          {s.unit === unit ? (
            <Badge tone="neutral" size="sm">
              this one
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "sees",
      header: "Holds",
      cell: (s) => {
        const p = presentSight(s);
        return (
          <span className={styles.cellStack}>
            <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.text}>
              {p.label}
            </Badge>
            {s.kind === "holds" ? <Parties ids={s.parties} /> : s.kind === "unknown" ? <span className={styles.cellReason}>{s.reason}</span> : null}
          </span>
        );
      },
    },
    {
      id: "open",
      header: "Open",
      cell: (s) =>
        s.kind === "holds" || s.kind === "transaction-only" ? <UpdateLink unit={s.unit} updateId={updateId} label={`offset ${s.offset ?? "?"}`} /> : null,
    },
  ];
  return (
    <Card
      title="Who sees it"
      level={3}
      description="Asks each participant's node for the transaction that created it, as the privacy view does."
      flush
      actions={
        <Button size="sm" icon="refresh" variant="secondary" busy={query.fetching} onClick={query.refetch}>
          Ask again
        </Button>
      }
    >
      {query.data ? (
        <Table
          columns={columns}
          rows={contractSights(query.data, contractId)}
          rowKey={(s) => s.unit}
          caption="Which validators hold the contract"
          hideCaption
          dense
        />
      ) : query.status === "error" ? (
        <div className={styles.cardPad}>
          <Callout tone="unknown" title="Not known">
            <p className={styles.reason}>{errorMessage(query.error)}</p>
          </Callout>
        </div>
      ) : (
        <div className={styles.cardPad}>
          <Pending query={query} what="each node's answer" lines={3} />
        </div>
      )}
    </Card>
  );
}
