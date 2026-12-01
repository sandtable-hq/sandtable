// Active contracts on a unit at a stated offset, read from the node page by page. The first page is
// read at the ledger end, and every later page at the offset the first one stated.

import { useState, type FormEvent } from "react";
import { Button, Card, cx, EmptyState, FieldRow, IconButton, Id, KeyValue, Table, TextField, type Column } from "@sandtable/ui";
import type { ActiveContract, WebContext } from "@sandtable/model";
import { filterContracts, ledgerKeys, ledgerRoutes, shortParty, templateName } from "../shared/index.ts";
import { Json, Parties, Pending, RefreshNote } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

const PAGE = 100;

interface PageRef {
  // Null: at the ledger end, which the response states.
  offset: number | null;
  token: string | null;
}

export function ContractsBrowser({ ctx, unit, party, onViewAs }: { ctx: WebContext; unit: string; party: string | null; onViewAs: (party: string) => void }) {
  const [pages, setPages] = useState<PageRef[]>([{ offset: null, token: null }]);
  const [filter, setFilter] = useState("");
  const [offsetText, setOffsetText] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const current = pages[pages.length - 1] ?? { offset: null, token: null };
  const key = ledgerKeys.contracts(unit, party, current.offset, current.token);
  const query = ctx.useQuery(key, (signal) =>
    ctx.api.call(ledgerRoutes.activeContracts, {
      params: { unit },
      body: { offset: current.offset ?? undefined, party: party ?? undefined, pageToken: current.token ?? undefined, pageSize: PAGE },
      signal,
    }),
  );
  const page = query.data;
  const offsetError = offsetText !== "" && !/^\d+$/.test(offsetText) ? "An offset is a whole number." : undefined;

  const readAt = (offset: number | null) => {
    setPages([{ offset, token: null }]);
    setSelected(null);
    if (offset === null) ctx.cache.invalidate(ledgerKeys.contracts(unit, party, null, null));
  };
  const read = (event: FormEvent) => {
    event.preventDefault();
    if (offsetError === undefined) readAt(offsetText === "" ? null : Number(offsetText));
  };

  const columns: Column<ActiveContract>[] = [
    { id: "id", header: "Contract", cell: (c) => <Id value={c.contractId} head={10} tail={6} what="the contract id" /> },
    {
      id: "template",
      header: "Template",
      cell: (c) => (
        <span className={styles.template} title={c.templateId}>
          {templateName(c.templateId)}
        </span>
      ),
    },
    { id: "signatories", header: "Signatories", cell: (c) => <Parties ids={c.signatories} /> },
    { id: "observers", header: "Observers", cell: (c) => <Parties ids={c.observers} /> },
    {
      id: "created",
      header: "Created at",
      numeric: true,
      cell: (c) => (c.createdAtOffset === null ? <span className={styles.muted}>unknown</span> : <span className={styles.mono}>{c.createdAtOffset}</span>),
    },
  ];

  const rows = page ? filterContracts(page.contracts, filter) : [];
  const chosen = page?.contracts.find((c) => c.contractId === selected) ?? null;
  const whose = party ? `Contracts ${shortParty(party)} is a stakeholder of` : "Every party's contracts";

  if (!page && query.status === "error") return <Pending query={query} what="active contracts" />;
  return (
    <div className={cx(chosen !== null && styles.detailColumns)}>
      <div className={styles.stack}>
        <RefreshNote query={query} />
        <Card
          title="Active contracts"
          description={page ? `${whose}, active on ${unit} at offset ${page.atOffset}. Page ${pages.length}.` : `${whose}, active on ${unit}.`}
          flush
          actions={
            <Button size="sm" icon="refresh" busy={query.fetching} onClick={() => readAt(null)}>
              Read again at the ledger end
            </Button>
          }
          footer={
            <div className={styles.footer}>
              <p className={styles.footerText}>
                {page ? `${rows.length} of ${page.contracts.length} on this page${filter.trim() === "" ? "" : " match the filter"}.` : "Reading…"}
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
            rowKey={(c) => c.contractId}
            caption={page ? `Active contracts on ${unit} at offset ${page.atOffset}` : `Active contracts on ${unit}`}
            hideCaption
            dense
            loading={!page}
            maxHeight="min(640px, 70vh)"
            selectedKey={selected}
            onRowSelect={(c) => setSelected(c.contractId === selected ? null : c.contractId)}
            empty={
              page && page.contracts.length === 0 ? (
                <EmptyState compact icon="ledger" title="No active contracts" description="None at this offset." />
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
            description={templateName(chosen.templateId)}
            actions={<IconButton icon="x" size="sm" label="Close the contract" onClick={() => setSelected(null)} />}
          >
            <div className={styles.stack}>
              <KeyValue
                items={[
                  { label: "Contract", value: <Id value={chosen.contractId} head={12} tail={8} what="the contract id" /> },
                  { label: "Template", value: <Id value={chosen.templateId} head={10} tail={26} what="the template id" /> },
                  { label: "Synchronizer", value: <Id value={chosen.synchronizerId} head={10} tail={6} what="the synchronizer id" /> },
                  { label: "Signatories", value: <Parties ids={chosen.signatories} onSelect={onViewAs} /> },
                  { label: "Observers", value: <Parties ids={chosen.observers} onSelect={onViewAs} /> },
                ]}
              />
              <Json value={chosen.payload} />
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
