// Active contracts on a unit at a stated offset, read from the node page by page. The first page is
// read at the ledger end, and every later page at the offset the first one stated. With a template
// (`?template=`), only that template's contracts, one column per field. Fields are decoded with the
// DAR's types where Sandtable can read them, and shown as the node returned them otherwise.

import { useState, type FormEvent } from "react";
import { Button, Card, cx, EmptyState, FieldRow, IconButton, Id, KeyValue, Table, TextField, type Column } from "@sandtable/ui";
import type { ActiveContract, WebContext } from "@sandtable/model";
import {
  decodeArguments,
  filterContracts,
  ledgerHref,
  ledgerKeys,
  ledgerRoutes,
  templateName,
  templateSearch,
  unitLocation,
  valueText,
  type Decoded,
  type ShownValue,
  type TemplateTypesResponse,
} from "../shared/index.ts";
import { ContractLink, Link, Parties, partyLabel, Pending, RefreshNote, useLedgerNav } from "./parts.tsx";
import { DecodedView, useTemplateTypes, ValueView } from "./Values.tsx";
import styles from "./LedgerScreen.module.css";

const PAGE = 100;

interface PageRef {
  // Null: at the ledger end, which the response states.
  offset: number | null;
  token: string | null;
}

interface ContractsBrowserProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  // Only this template's contracts. Null for every template.
  template: string | null;
  onTemplate: (template: string | null) => void;
  onViewAs: (party: string) => void;
}

interface Row {
  contract: ActiveContract;
  decoded: Decoded;
  types: TemplateTypesResponse | undefined;
}

export function ContractsBrowser({ ctx, unit, party, template, onTemplate, onViewAs }: ContractsBrowserProps) {
  const nav = useLedgerNav();
  const [pages, setPages] = useState<PageRef[]>([{ offset: null, token: null }]);
  const [filter, setFilter] = useState("");
  const [offsetText, setOffsetText] = useState("");
  const [templateText, setTemplateText] = useState(template ?? "");
  const [selected, setSelected] = useState<string | null>(null);
  const current = pages[pages.length - 1] ?? { offset: null, token: null };
  const key = ledgerKeys.contracts(unit, party, current.offset, current.token, template);
  const query = ctx.useQuery(key, (signal) =>
    ctx.api.call(ledgerRoutes.activeContracts, {
      params: { unit },
      body: {
        offset: current.offset ?? undefined,
        party: party ?? undefined,
        template: template ?? undefined,
        pageToken: current.token ?? undefined,
        pageSize: PAGE,
      },
      signal,
    }),
  );
  const page = query.data;
  const types = useTemplateTypes(ctx, page?.contracts.map((c) => c.templateId) ?? []);
  const offsetError = offsetText !== "" && !/^\d+$/.test(offsetText) ? "An offset is a whole number." : undefined;

  const readAt = (offset: number | null) => {
    setPages([{ offset, token: null }]);
    setSelected(null);
    if (offset === null) ctx.cache.invalidate(ledgerKeys.contracts(unit, party, null, null, template));
  };
  const read = (event: FormEvent) => {
    event.preventDefault();
    if (offsetError === undefined) readAt(offsetText === "" ? null : Number(offsetText));
  };
  const applyTemplate = (event: FormEvent) => {
    event.preventDefault();
    const next = templateText.trim();
    onTemplate(next === "" ? null : next);
  };

  const rows: Row[] = (page ? filterContracts(page.contracts, filter) : []).map((contract) => {
    const t = types?.get(contract.templateId);
    return { contract, types: t, decoded: decodeArguments(contract.payload, t, nav.isParty) };
  });
  // With a template, one column per field of its record, from the DAR's types or the first contract.
  const fieldNames = template === null ? [] : columnsOf(rows);
  const columns: Column<Row>[] = [
    {
      id: "id",
      header: "Contract",
      minWidth: "9rem",
      cell: (r) => <ContractLink unit={unit} contractId={r.contract.contractId} templateId={r.contract.templateId} />,
    },
    ...(template === null
      ? [
          {
            id: "template",
            header: "Template",
            cell: (r: Row) => (
              <span className={styles.template} title={r.contract.templateId}>
                {templateName(r.contract.templateId)}
              </span>
            ),
          },
          {
            id: "fields",
            header: "Fields",
            cell: (r: Row) => <span className={styles.fieldSummary}>{valueText(r.decoded.value, nav.aliasOf, 90)}</span>,
            dropWhenNarrow: true,
          },
        ]
      : fieldNames.map((name): Column<Row> => ({
          id: `field:${name}`,
          header: name,
          minWidth: "7rem",
          cell: (r) => <FieldCell value={fieldOf(r.decoded.value, name)} unit={unit} />,
        }))),
    { id: "signatories", header: "Signatories", cell: (r) => <Parties ids={r.contract.signatories} /> },
    { id: "observers", header: "Observers", cell: (r) => <Parties ids={r.contract.observers} />, dropWhenNarrow: true },
    {
      id: "created",
      header: "Created at",
      numeric: true,
      cell: (r) =>
        r.contract.createdAtOffset === null ? <span className={styles.muted}>unknown</span> : <span className={styles.mono}>{r.contract.createdAtOffset}</span>,
    },
  ];

  const chosen = rows.find((r) => r.contract.contractId === selected) ?? null;
  const whose = party ? `Contracts ${partyLabel(nav, party)} is a stakeholder of` : "Every party's contracts";
  const which = template === null ? "" : ` of ${template}`;
  const pageTemplates = [...new Set((page?.contracts ?? []).map((c) => templateName(c.templateId)))].sort();

  if (!page && query.status === "error") return <Pending query={query} what="active contracts" />;
  return (
    <div className={cx(chosen !== null && styles.detailColumns)}>
      <div className={styles.stack}>
        <RefreshNote query={query} />
        <Card
          title={template === null ? "Active contracts" : `Active ${template} contracts`}
          description={page ? `${whose}${which}, active on ${unit} at offset ${page.atOffset}. Page ${pages.length}.` : `${whose}${which}, active on ${unit}.`}
          flush
          actions={
            <Button size="sm" icon="refresh" busy={query.fetching} onClick={() => readAt(null)}>
              Read again at the ledger end
            </Button>
          }
          footer={
            <div className={styles.footer}>
              <p className={styles.footerText}>
                {page
                  ? `${rows.length} of ${page.contracts.length} on this page${filter.trim() === "" ? "" : " match the filter"}${template === null ? "" : `, of ${page.read} the node returned`}.`
                  : "Reading…"}
              </p>
              <div className={styles.toolbarGroup}>
                <Button size="sm" icon="chevron-left" disabled={pages.length === 1} onClick={() => setPages(pages.slice(0, -1))}>
                  Previous page
                </Button>
                <Button
                  size="sm"
                  iconEnd="chevron-right"
                  disabled={!page || page.nextPageToken === null}
                  onClick={() => page && page.nextPageToken !== null && setPages([...pages, { offset: page.atOffset, token: page.nextPageToken }])}
                >
                  Next page
                </Button>
              </div>
            </div>
          }
        >
          <div className={styles.cardBar}>
            <form onSubmit={applyTemplate}>
              <FieldRow>
                <TextField
                  className={styles.templateField}
                  label="Template"
                  hint="Module:Template, or #package:Module:Template"
                  value={templateText}
                  list={`templates-${unit}`}
                  spellCheck={false}
                  onChange={(event) => setTemplateText(event.target.value)}
                />
                <datalist id={`templates-${unit}`}>
                  {pageTemplates.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <Button type="submit">Show</Button>
                {template !== null ? (
                  <Button variant="ghost" onClick={() => onTemplate(null)}>
                    Every template
                  </Button>
                ) : null}
              </FieldRow>
            </form>
            <form onSubmit={read}>
              <FieldRow>
                <TextField
                  className={styles.barField}
                  label="Read at offset"
                  hint="Empty: the ledger end"
                  inputMode="numeric"
                  value={offsetText}
                  error={offsetError}
                  onChange={(event) => setOffsetText(event.target.value.trim())}
                />
                <Button type="submit" disabled={offsetError !== undefined}>
                  Read
                </Button>
              </FieldRow>
            </form>
            <div className={styles.cardBarFields}>
              <TextField
                className={styles.barField}
                label="Filter this page"
                hint="Template, contract id, or stakeholder"
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
          </div>
          <Table
            columns={columns}
            rows={rows}
            rowKey={(r) => r.contract.contractId}
            caption={page ? `Active contracts on ${unit} at offset ${page.atOffset}` : `Active contracts on ${unit}`}
            hideCaption
            dense
            loading={!page}
            maxHeight="min(640px, 70vh)"
            selectedKey={selected}
            onRowSelect={(r) => setSelected(r.contract.contractId === selected ? null : r.contract.contractId)}
            empty={
              page && page.contracts.length === 0 ? (
                <EmptyState
                  compact
                  icon="ledger"
                  title={template === null ? "No active contracts" : `No active ${template} contracts`}
                  description={
                    page.nextPageToken === null
                      ? `None at offset ${page.atOffset}${party ? ` that ${partyLabel(nav, party)} is a stakeholder of` : ""}.`
                      : `None among the ${page.read} the node returned for this page. Read the next page for more.`
                  }
                />
              ) : (
                <EmptyState compact icon="search" title="No match" description="None on this page matches the filter." />
              )
            }
          />
        </Card>
      </div>
      {chosen ? (
        <div className={styles.sticky}>
          <Card
            title="Contract"
            level={3}
            description={templateName(chosen.contract.templateId)}
            actions={<IconButton icon="x" size="sm" label="Close the contract" onClick={() => setSelected(null)} />}
          >
            <div className={styles.stack}>
              <KeyValue
                items={[
                  { label: "Contract", value: <Id value={chosen.contract.contractId} head={12} tail={8} what="the contract id" /> },
                  { label: "Template", value: <Id value={chosen.contract.templateId} head={10} tail={26} what="the template id" /> },
                  { label: "Synchronizer", value: <Id value={chosen.contract.synchronizerId} head={10} tail={6} what="the synchronizer id" /> },
                  { label: "Signatories", value: <Parties ids={chosen.contract.signatories} onSelect={onViewAs} /> },
                  { label: "Observers", value: <Parties ids={chosen.contract.observers} onSelect={onViewAs} /> },
                ]}
              />
              <DecodedView
                decoded={chosen.decoded}
                raw={chosen.contract.payload}
                unit={unit}
                source={chosen.types?.status === "read" ? chosen.types.source : null}
              />
              <Link
                href={ledgerHref(
                  nav.base,
                  unitLocation(unit, { tab: "contracts", contractId: chosen.contract.contractId }),
                  templateSearch(chosen.contract.templateId),
                )}
              >
                Open its lifecycle: created, used, archived, and who sees it
              </Link>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}

// The field names to show as columns: the record's, in order, from the first contract that decoded
// to a record.
function columnsOf(rows: readonly Row[]): string[] {
  for (const row of rows) if (row.decoded.value.kind === "record") return row.decoded.value.fields.map((field) => field.name);
  return [];
}

function fieldOf(value: ShownValue, name: string): ShownValue | null {
  return value.kind === "record" ? (value.fields.find((field) => field.name === name)?.value ?? null) : null;
}

// A field in a table cell: plain values as they are, records and lists in one line.
function FieldCell({ value, unit }: { value: ShownValue | null; unit: string }) {
  const nav = useLedgerNav();
  if (value === null) return <span className={styles.muted}>not set</span>;
  if (value.kind === "record" || value.kind === "list" || value.kind === "map" || value.kind === "variant")
    return <span className={styles.fieldSummary}>{valueText(value, nav.aliasOf, 80)}</span>;
  return <ValueView value={value} unit={unit} />;
}
