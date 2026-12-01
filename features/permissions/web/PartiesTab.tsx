// Who can act or read as each party, on which validator. A validator that could not be read is shown
// as unknown for every party, never as one where nobody has access.

import type { QueryResult, ScreenRoute, WebContext } from "@sandtable/model";
import { Badge, ButtonLink, Callout, Card, EmptyState, Id, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import { shortParty } from "../shared/requests.ts";
import type { PartiesResponse, PartyAccess } from "../shared/types.ts";
import { LoadingCards, StaleCallout, UnknownCallout, errorMessage, useSearch } from "./common.tsx";
import { accessPhrases, accessRows, accessSummary, describeGrant, filterParties, partyIdHead, partyNamer, tryLink, type AccessRow } from "./view.ts";
import styles from "./Permissions.module.css";

export function PartiesTab({ ctx, route, query }: { ctx: WebContext; route: ScreenRoute; query: QueryResult<PartiesResponse> }) {
  const search = useSearch(ctx, route);
  if (query.data === undefined) {
    return query.status === "error" ? (
      <UnknownCallout title="Party access unknown" reason={errorMessage(query.error)} onRetry={query.refetch} />
    ) : (
      <LoadingCards what="Reading every validator's users and parties" count={3} />
    );
  }
  const data = query.data;
  const text = search.get("q");
  const unit = search.get("unit");
  const parties = filterParties(data.parties, { text, unit });
  const units = data.parties[0]?.units.map((entry) => entry.unit) ?? data.unknown.map((entry) => entry.unit);
  const name = partyNamer(data.parties.map((party) => ({ id: party.id, alias: party.alias })));
  return (
    <div className={styles.stack}>
      <StaleCallout query={query} what="This list" />
      {data.notes.length > 0 ? (
        <Callout tone="unknown" title="Part of this is unknown" role="status">
          <ul className={styles.list}>
            {data.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      <div className={styles.filters}>
        <TextField label="Search" type="search" placeholder="Alias or party id" value={text} onChange={(event) => search.set("q", event.target.value)} />
        <SelectField
          label="Hosted on"
          value={unit}
          onChange={(event) => search.set("unit", event.target.value)}
          options={[{ value: "", label: "Any validator" }, ...units.map((id) => ({ value: id, label: id }))]}
        />
      </div>
      <p className={styles.muted}>A validator that does not host a party has none of its transactions, whatever its users' rights.</p>
      {parties.length === 0 ? (
        <Card>
          <EmptyState compact icon="search" title="No party matches" description="Change the search or the validator." />
        </Card>
      ) : null}
      {parties.map((party) => (
        <PartyCard key={party.id} ctx={ctx} base={route.base} party={party} name={name} />
      ))}
    </div>
  );
}

function PartyCard({ ctx, base, party, name }: { ctx: WebContext; base: string; party: PartyAccess; name: (id: string) => string }) {
  const title = (
    <span className={styles.inline}>
      <span>{party.alias ?? shortParty(party.id)}</span>
      {party.inSpec ? (
        <Badge tone="ok" size="sm">
          in spec
        </Badge>
      ) : null}
      {party.hostedOn.length === 0 ? (
        <Badge tone="attention" size="sm" title="No validator that was read hosts it. A right can outlive its party's validator">
          not hosted
        </Badge>
      ) : null}
    </span>
  );
  const columns: Column<AccessRow>[] = [
    {
      id: "unit",
      header: "Validator",
      width: "18%",
      cell: (row) =>
        row.first ? (
          <span className={styles.groupUnit}>
            <span className={styles.unitName}>{row.unit}</span>
            {row.kind === "unknown" ? null : <span className={styles.unitNote}>{row.hosted ? "hosts it" : "does not host it"}</span>}
          </span>
        ) : null,
    },
    {
      id: "user",
      header: "User",
      width: "22%",
      cell: (row) =>
        row.kind === "user" ? (
          <span className={styles.inline}>
            <span className={styles.userId}>{row.user.user}</span>
            {row.user.sandtable ? (
              <Badge tone="neutral" size="sm">
                Sandtable
              </Badge>
            ) : null}
          </span>
        ) : row.kind === "unknown" ? (
          <Badge tone="unknown" glyph="question" size="sm">
            unknown
          </Badge>
        ) : (
          <span className={styles.muted}>No user of {row.unit} can act, read, or execute as it.</span>
        ),
    },
    {
      id: "can",
      header: "Can",
      cell: (row) =>
        row.kind === "user" ? (
          <span className={styles.chips}>
            {accessPhrases(row.user).map((entry) => {
              const [first] = entry.grants;
              const grant = first === undefined ? null : describeGrant(first, name);
              return (
                <span key={entry.what} className={`${styles.chip} ${entry.what === "act" ? styles.chipSpec : ""}`} title={grant?.title}>
                  {entry.what}
                  {grant !== null && first?.basis !== "direct" ? (
                    <span className={styles.chipMark}>
                      · through {grant.label}
                      {first?.basis === "assumed" ? ", assumed" : ""}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </span>
        ) : row.kind === "unknown" ? (
          <span className={styles.muted}>{row.reason}</span>
        ) : null,
    },
    {
      id: "try",
      header: <span className={styles.muted}>Check</span>,
      align: "end",
      cell: (row) => {
        if (row.kind !== "user") return null;
        const to = tryLink(base, { unit: row.unit, user: row.user.user, ability: row.user.actAs.length > 0 ? "actAs" : "readAs", party: party.id });
        return (
          <ButtonLink href={to} size="sm" onNavigate={(href) => ctx.navigate(href)}>
            Try
          </ButtonLink>
        );
      },
    },
  ];
  return (
    <Card
      title={title}
      description={
        <span className={styles.stackTight}>
          <Id value={party.id} head={partyIdHead(party.id)} tail={6} what="the party id" />
          <span>
            {party.hostedOn.length > 0 ? `Hosted on ${party.hostedOn.join(", ")}. ` : ""}
            {accessSummary(party)}.
          </span>
        </span>
      }
      flush
    >
      <Table
        caption={`Users with access to ${party.alias ?? party.id}, per validator`}
        hideCaption
        dense
        columns={columns}
        rows={accessRows(party)}
        rowKey={(row) => row.key}
      />
    </Card>
  );
}
